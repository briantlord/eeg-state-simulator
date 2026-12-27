import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writePanel } from '../prep/reference/pooled_panel.mts';
import { composeState } from '../src/core/generators/compose.ts';
import { individualTruth } from '../src/core/generators/individualModel.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { releasedOptions } from '../src/core/release.ts';

const recipe = { frontalOffset: -0.25, posteriorOffset: -0.15, sharedSpread: 0.34,
  frontalSpread: 0.09, posteriorSpread: 0.08 };
const model = { id: 'pooled-v9', stage: 'frozen', recipe };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function trial(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'pooled-panel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, 'panel'), source = join(root, 'model.json');
  writeFileSync(source, JSON.stringify(model, null, 2) + '\r\n');
  return { out, source, args: ['00000000', '4294967295', out, source] };
}

test('a matched panel preserves named controls, channel order, model bytes and gain identities', t => {
  const { out, source, args } = trial(t);
  writePanel(args, 30);
  const meta = JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8'));
  assert.equal(meta.seed, 0);
  assert.equal(meta.participantSeed, 0xffffffff);
  assert.equal(meta.fs, 256);
  assert.equal(meta.n, 30 * 256);
  assert.deepEqual(meta.channels, ALL_CHANNELS);
  assert.equal(meta.modelSha256, sha(readFileSync(source)));
  assert.match(meta.eventsSha256, /^[a-f0-9]{64}$/);
  assert.match(meta.auxiliarySha256, /^[a-f0-9]{64}$/);
  const names = ['adaptive-v7', 'individual-v8', 'pooled-v9', 'common-only'];
  assert.deepEqual(Object.keys(meta.arms), names);
  assert.equal(readdirSync(out).length, 5);
  for (const name of names) {
    const bytes = readFileSync(join(out, name + '.f64'));
    assert.equal(bytes.length, meta.n * meta.channels.length * 8);
    const arm = meta.arms[name];
    assert.equal(arm.sha256, sha(bytes));
    if (name === 'adaptive-v7' || name === 'individual-v8') {
      const run = composeState(meta.seed, 'n3', meta.n, meta.fs,
        releasedOptions({ spectralModel: name, participantSeed: meta.participantSeed }));
      for (const [c, channel] of run.channels.entries()) {
        for (const i of [0, 1, 127, meta.n - 1]) {
          assert.equal(bytes.readDoubleLE((c * meta.n + i) * 8), channel[i]);
        }
      }
      const truth = run.truth.individualModel;
      assert.equal(arm.frontalGain, truth?.frontalGain ?? run.truth.adaptiveModel!.sigmaGain);
      assert.equal(arm.posteriorGain, truth?.posteriorGain ?? run.truth.adaptiveModel!.sigmaGain);
    } else {
      const target = name === 'pooled-v9' ? recipe : { ...recipe, frontalSpread: 0, posteriorSpread: 0 };
      const expected = individualTruth(target, meta.participantSeed);
      assert.equal(arm.frontalGain, expected.frontalGain);
      assert.equal(arm.posteriorGain, expected.posteriorGain);
    }
  }
  assert.equal(new Set(names.map(name => meta.arms[name].sha256)).size, 4);
  assert.throws(() => writePanel(args, 30), /EEXIST/);
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'meta.json'), 'utf8')), meta);
});

test('input errors fail before panel creation', t => {
  const { out, source, args } = trial(t);
  assert.throws(() => writePanel([]), /Usage/);
  for (const malformed of ['', '1e4', ' 1', '-1', '4294967296', '0.5']) {
    assert.throws(() => writePanel([malformed, '0', out, source]), /seed/i);
    assert.throws(() => writePanel(['0', malformed, out, source]), /seed/i);
  }
  for (const input of [
    { ...model, stage: 'draft' }, { ...model, id: 'individual-v8' }, null,
    ...[{ sharedSpread: 0 }, { frontalSpread: -0.1 }, { posteriorSpread: 1.2 },
      { frontalOffset: 1.1 }, { frontalOffset: null }, { posteriorOffset: '0' },
      { sharedSpread: 0.25, frontalSpread: 0.25, posteriorSpread: 0.25 },
      { sharedSpread: 0.25, frontalSpread: 0.5, posteriorSpread: 0.5 },
      { unknown: 0 }].map(changes => ({ ...model, recipe: { ...recipe, ...changes } })),
  ]) {
    writeFileSync(source, JSON.stringify(input));
    assert.throws(() => writePanel(args), /recipe|covariance/);
  }
  assert.equal(existsSync(out), false);
});
