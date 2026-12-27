import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defaultStates, jobAt, planBatch, runBatch, type BatchConfig } from '../src/io/batch.ts';

const config: BatchConfig = { records: 2, epochs: 2, seed: 4100, states: ['n2', 'n3'], profile: 'released' };
const limits = { workers: 2, maxGiB: 1, minFreeGiB: 0 };
function tempRoot(): string { return mkdtempSync(join(tmpdir(), 'eegsim-batch-test-')); }
function cleanup(root: string): void {
  const absolute = resolve(root);
  assert.equal(dirname(absolute), resolve(tmpdir()));
  assert.ok(absolute.startsWith(join(resolve(tmpdir()), 'eegsim-batch-test-')));
  rmSync(absolute, { recursive: true, force: true });
}

for (const spectralModel of ['regional-v5', 'traveling-v6', 'adaptive-v7', 'individual-v8'] as const) {
  test(`${spectralModel} fixes a participant across the realization seed range`, () => {
    const regional = { ...config, spectralModel };
    assert.equal('participantSeed' in planBatch(regional, limits), false);
    for (const participantSeed of [0, 0xffffffff]) {
      const c = { ...regional, participantSeed };
      assert.equal(planBatch(c, limits).participantSeed, participantSeed);
      assert.equal(jobAt(c, 1).seed, config.seed + 1);
    }
    for (const participantSeed of [-1, 0.5, NaN, Infinity, 0x100000000]) {
      assert.throws(() => planBatch({ ...regional, participantSeed }, limits), /participant-seed/);
    }
    assert.throws(() => planBatch({ ...config, participantSeed: 1 }, limits), /regional-v5/);
    assert.throws(() => planBatch({ ...config, spectralModel: 'hmc-v4', participantSeed: 0 }, limits), /regional-v5/);
  });
}

test('batch planning is balanced and seed-unique without allocating a job list', () => {
  const c = { ...config, records: 10000, states: defaultStates() };
  const p = planBatch(c, { ...limits, maxGiB: 500 });
  assert.equal(p.fitsBudget, true);
  assert.equal(jobAt(c, 9999).seed, 14099);
  assert.equal(jobAt(c, 6).state, 'wake_eo');
  assert.equal(p.rawSignalGiB, 10000 * 2 * 30 * 256 * 21 * 8 / 1024 ** 3);
  for (const invalid of [{ ...c, seed: 0xffffffff }, { ...c, epochs: 21 }, { ...c, states: ['n3', 'n3'] }, { ...c, records: NaN }]) {
    assert.throws(() => planBatch(invalid as BatchConfig, limits));
  }
});

test('parallel batch preserves exporter bytes; resume regenerates only missing records and catches corruption', async () => {
  const root = tempRoot(), out = join(root, 'dataset');
  try {
    const first = await runBatch(out, config, limits);
    assert.equal(first.completed, 2);
    const firstDir = join(out, jobAt(config, 0).id), secondDir = join(out, jobAt(config, 1).id);
    const signalPath = join(secondDir, 'epoch_00000/signal.f64');
    const expected = readFileSync(signalPath);
    assert.equal(existsSync(join(secondDir, 'epoch_00000/signal.csv')), false);
    const standalone = join(root, 'standalone');
    const exported = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', 'bin/eegsim-export.mts',
      '--seed', '4101', '--state', 'n3', '--epochs', '2', '--out', standalone], { encoding: 'utf8', windowsHide: true });
    assert.equal(exported.status, 0, exported.stderr);
    for (let e = 0; e < 2; e++) {
      const epoch = `epoch_${String(e).padStart(5, '0')}`;
      assert.deepEqual(readFileSync(join(secondDir, epoch, 'signal.f64')), readFileSync(join(standalone, epoch, 'signal.f64')));
      assert.deepEqual(readFileSync(join(secondDir, epoch, 'sidecar.json')), readFileSync(join(standalone, epoch, 'sidecar.json')));
    }
    assert.ok(existsSync(join(standalone, 'epoch_00000/signal.csv')), 'legacy exporter still writes CSV');
    const mtime = statSync(join(firstDir, 'complete.json')).mtimeMs;
    const resumed = await runBatch(out, config, { ...limits, workers: 1 }, 'resume');
    assert.equal(resumed.generatedThisRun, 0);
    assert.equal(statSync(join(firstDir, 'complete.json')).mtimeMs, mtime);
    // Interrupted outputs are never mistaken for complete records or silently discarded.
    renameSync(secondDir, join(root, 'retained-record'));
    const partial = join(out, '.partial-record_0000000001-test');
    mkdirSync(partial); writeFileSync(join(partial, 'incomplete.f64'), Buffer.alloc(32));
    const repaired = await runBatch(out, config, { ...limits, workers: 1 }, 'resume');
    assert.equal(repaired.generatedThisRun, 1);
    assert.deepEqual(readFileSync(signalPath), expected);
    assert.ok(existsSync(partial));
    const verified = await runBatch(out, config, limits, 'verify');
    assert.equal(verified.completed, 2);
    assert.equal(verified.partialDirectories, 1);
    assert.equal(verified.partialBytes, 32);
    for (const name of ['record_0000000002', 'record_123', 'misc']) {
      const extra = join(out, name);
      mkdirSync(extra);
      for (const mode of ['verify', 'resume'] as const) {
        await assert.rejects(runBatch(out, config, limits, mode), /Unexpected/);
        assert.ok(existsSync(extra), 'unexpected entries are preserved for inspection');
      }
      renameSync(extra, join(root, name));
    }
    // A receipt listing only ordinary files cannot reveal an extra empty epoch directory.
    mkdirSync(join(firstDir, 'epoch_99999'));
    await assert.rejects(runBatch(out, config, limits, 'verify'), /Unexpected/);
    renameSync(join(firstDir, 'epoch_99999'), join(root, 'unexpected-epoch'));
    await assert.rejects(runBatch(out, { ...config, seed: 5000 }, limits, 'resume'), /recipe/);
    writeFileSync(join(out, '.batch.lock'), 'active');
    await assert.rejects(runBatch(out, config, limits, 'resume'), /EEXIST/);
    assert.equal(readFileSync(join(out, '.batch.lock'), 'utf8'), 'active');
    rmSync(join(out, '.batch.lock'));
    const corrupted = Buffer.from(expected); corrupted[0] = corrupted[0]! ^ 1;
    writeFileSync(signalPath, corrupted);
    await assert.rejects(runBatch(out, config, limits, 'resume'), /Checksum mismatch/);
    assert.deepEqual(readFileSync(signalPath), corrupted, 'corrupt evidence is never overwritten');
    assert.equal(existsSync(join(out, '.batch.lock')), false);
  } finally { cleanup(root); }
});

test('batch publishes and verifies a record under a long output path', async () => {
  const root = tempRoot();
  // Leave room for the final record, but push the worker's temporary path past MAX_PATH.
  const out = join(root, 'd'.repeat(Math.max(1, 225 - root.length - 1)));
  const single = { ...config, records: 1, epochs: 1 };
  try {
    const generated = await runBatch(out, single, limits);
    assert.equal(generated.generatedThisRun, 1);
    const verified = await runBatch(out, single, limits, 'verify');
    assert.equal(verified.completed, 1);
    assert.equal(verified.partialDirectories, 0);
  } finally { cleanup(root); }
});

test('budget and disk admission stop generation without losing existing files', async () => {
  const root = tempRoot();
  try {
    const out = join(root, 'dataset');
    await assert.rejects(runBatch(out, config, { ...limits, maxGiB: 0.00001 }), /reserves/);
    assert.equal(existsSync(out), false);
    await assert.rejects(runBatch(out, config, { ...limits, minFreeGiB: 1e12 }), /Free disk/);
    assert.deepEqual(readdirSync(out).sort(), ['dataset.json', 'progress.json']);
    const resumed = await runBatch(out, config, limits, 'resume');
    assert.equal(resumed.completed, 2);
    await assert.rejects(runBatch(out, config, limits), /EEXIST/);
  } finally { cleanup(root); }
});
