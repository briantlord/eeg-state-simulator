import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { writeSigmaPanel } from '../prep/reference/sigma_panel.mts';
import adaptive from '../prep/fixtures/adaptive_model_v7.json' with {type: 'json'};
import pooled from '../prep/fixtures/pooled_model_v9.json' with {type: 'json'};
import { composeState } from '../src/core/generators/compose.ts';
import { replayEventWaveform } from '../src/core/generators/graphoelements.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { REGIONAL_MODEL } from '../src/core/generators/regionalModel.ts';
import { N3_MODEL } from '../src/core/generators/slowWaveModel.ts';
import { TRAVELING_MODEL } from '../src/core/generators/travelingModel.ts';
import { releasedOptions } from '../src/core/release.ts';
import { resolveSpectrum } from '../src/core/spectrum.ts';

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const seed = 79201, participantSeed = 79101, n = 30 * 256;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'sigma-panel-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return {root, folder: join(root, 'panel')};
}

test('sigma probe rejects incomplete arguments, invalid seeds and existing folders', t => {
  const {root, folder} = fixture(t);
  assert.throws(() => writeSigmaPanel(['1', '2']), /Usage/);
  for (const bad of ['1.5', ' 4', '-1', '4294967296', 'NaN', '']) {
    assert.throws(() => writeSigmaPanel([bad, '1', folder], 30), RangeError);
    assert.throws(() => writeSigmaPanel(['0', bad, folder], 30), RangeError);
  }
  assert.throws(() => writeSigmaPanel(['0', '4294967295', root], 30), /EEXIST/);
  assert.deepEqual(readdirSync(root), []);
});

test('sigma parts reconstruct both leads, separate event types and predict a fourth gain setting', t => {
  const {folder} = fixture(t);
  writeSigmaPanel([String(seed), String(participantSeed), folder], 30);
  const meta = JSON.parse(readFileSync(join(folder, 'meta.json'), 'utf8'));
  const raw = readFileSync(join(folder, 'full.f64'));
  const parts = readFileSync(join(folder, 'parts.f64'));
  assert.deepEqual([meta.seed, meta.participantSeed, meta.fs, meta.n], [seed, participantSeed, 256, n]);
  assert.deepEqual(meta.channels, ALL_CHANNELS);
  assert.deepEqual(meta.parts, ['gain', 'residual', 'fast', 'slow', 'other', 'noEvents']);
  assert.equal(meta.fullSha256, sha(raw));
  assert.equal(meta.partsSha256, sha(parts));
  assert.ok(meta.maxError >= 0 && meta.maxError < 1e-9);
  assert.equal(raw.length, n*ALL_CHANNELS.length*8);
  assert.equal(parts.length, n*6*2*8);

  const factor = .75;
  const probe = composeState(seed, 'n3', n, 256, releasedOptions({
    participantSeed, suppressGraphoelements: true, spectralOverride: resolveSpectrum('n3', 'hmc-v3')!,
    slowWaveOverride: N3_MODEL, regionalOverride: REGIONAL_MODEL, travelingOverride: TRAVELING_MODEL,
    adaptiveOverride: adaptive, individualOverride: {
      ...pooled.recipe,
      frontalOffset: pooled.recipe.frontalOffset + Math.log(factor),
      posteriorOffset: pooled.recipe.posteriorOffset + Math.log(factor),
    },
  }));
  assert.equal(meta.eventsSha256, sha(JSON.stringify(probe.events)));
  const counts = ['spindle_fast', 'spindle_slow', 'slow_oscillation'].map(
    type => probe.events.filter(e => e.type === type).length);
  assert.ok(counts.every(x => x > 0));
  assert.deepEqual([meta.counts.fast, meta.counts.slow, meta.counts.other], counts);

  const leads = [{Fp1: .5, Fp2: .5, Cz: -1}, {Pz: 1, O1: -.5, O2: -.5}];
  for (const [lead, weights] of leads.entries()) {
    const bipolar = (sample: (channel: number) => number) => Object.entries(weights).reduce(
      (sum, [name, weight]) => sum + weight*sample(ALL_CHANNELS.indexOf(name)), 0);
    // Verify the spindle labels independently of reconstruction: swapping
    // components could otherwise preserve the full sum. Spindles have zero delay.
    const spindle = ['spindle_fast', 'spindle_slow'].map(type => {
      const result = new Float64Array(n);
      for (const event of probe.events.filter(e => e.type === type)) {
        assert.ok(event.projection.delaySamples.every(d => d === 0));
        const scale = bipolar(c => event.projection.weights[c]!) * 10**(probe.truth.snrDb/20);
        replayEventWaveform(event).forEach((value, i) => {
          const j = event.projection.startSample+i;
          if (j >= 0 && j < n) result[j] = result[j]! + value*scale;
        });
      }
      return result;
    });
    let max = 0;
    for (let i = 0; i < n; ++i) {
      const value = (part: number) => parts.readDoubleLE(((part*2+lead)*n+i)*8);
      const full = bipolar(c => raw.readDoubleLE((c*n+i)*8));
      const expected = bipolar(c => probe.channels[c]![i]!);
      max = Math.max(max, Math.abs(value(0)+value(1)-value(5)),
        Math.abs(value(5)+value(2)+value(3)+value(4)-full),
        Math.abs(value(2)-spindle[0]![i]!), Math.abs(value(3)-spindle[1]![i]!),
        Math.abs(factor*value(0)+value(1)-expected));
    }
    assert.ok(max < 1e-9, `Lead ${lead} reconstruction error ${max}`);
  }
});
