/**
 * From the repository root, supply a trusted extracted 0.18.1 source tree:
 * node --experimental-strip-types --no-warnings docs/validation/0.19.0/reference-benchmark.mjs PATH_TO_0.18.1
 * Add --write to refresh the adjacent result. Only one synthesis runs at a time.
 *
 * Use the same 300 s N3 case and montage order as the architecture review. Measure
 * the actual 0.18.1 rebuild against a hot projection from one prepared 0.19.0 record.
 * Include the guarded Fz comparison on both sides. Exclude scheduling, transfer,
 * periodograms, canvas work and assertions. This is a Node timing, not UI latency.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { endianness } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [path, flag] = process.argv.slice(2);
assert.ok(path && (!flag || flag === '--write') && process.argv.length <= 4,
  'Supply PATH_TO_0.18.1 followed by optional --write');
const baseline = realpathSync(path);
const current = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
assert.notEqual(baseline, current);
assert.equal(endianness(), 'LE', 'Result digests require little-endian samples');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
async function load(root, version) {
  const pkg = json(join(root, 'package.json'));
  assert.equal(pkg.name, 'eeg-state-simulator');
  assert.equal(pkg.version, version);
  const from = file => import(pathToFileURL(join(root, file)).href);
  const calibration = json(join(root, 'prep/fixtures/snr_calibration.json'));
  const { modelFingerprint } = await from('src/io/provenance.ts');
  assert.deepEqual(modelFingerprint(), calibration.fingerprint, 'Stale calibration');
  const module = await from('src/ui/fullband.ts');
  return { module, calibration };
}
const previous = await load(baseline, '0.18.1');
const next = await load(current, '0.19.0');
assert.deepEqual(previous.calibration, next.calibration, 'Different generator inputs');
const base = { state: 'n3', seed: 20260728, durationS: 300,
  compose: { spectralModel: 'individual-v8', participantSeed: 78501 } };
const modes = ['linked-mastoid', 'average', 'laplacian', 'as-generated', 'contralateral'];
const repeats = 3;
const prepare = () => next.module.prepareFullBandRecording({ ...base, reference: modes[0] });
const round = x => Number(x.toFixed(3));
const median = values => [...values].sort((a, b) => a-b)[values.length >> 1];
function time(operation) {
  const t = performance.now(), result = operation();
  return { ms: round(performance.now() - t), result };
}
function rebuild(reference) {
  const record = previous.module.buildFullBandOverview({ ...base, reference });
  return { record, fz: previous.module.fullBandComparison(record, 'Fz') };
}
function reuse(prepared, reference) {
  const record = next.module.referenceFullBandRecording(prepared, reference);
  return { record, fz: next.module.fullBandComparison(record, 'Fz') };
}
function digest({ record, fz }) {
  assert.ok(fz);
  const hash = createHash('sha256');
  for (const channel of [...record.raw, ...record.overviewRaw, ...record.overviewHighPassed, fz.raw, fz.filtered]) {
    hash.update(channel);
  }
  return hash.digest('hex');
}
const cases = modes.map(mode => ({ mode, rebuildMs: [], reuseMs: [], sha256: '' }));
const prepareMs = [];
function trial(index, warmup) {
  const start = time(prepare), prepared = start.result;
  if (!warmup) prepareMs.push(start.ms);
  for (const [i, entry] of cases.entries()) {
    // Alternate which path goes first. Each trial keeps only one prepared record.
    const oldRun = () => time(() => rebuild(entry.mode));
    const newRun = () => time(() => reuse(prepared, entry.mode));
    const [old, hot] = (index + i) % 2 ? [oldRun(), newRun()] : [newRun(), oldRun()].reverse();
    const expected = digest(old.result);
    assert.equal(digest(hot.result), expected);
    assert.deepEqual(hot.result, old.result);
    if (entry.sha256) assert.equal(entry.sha256, expected, 'Unstable waveform');
    entry.sha256 = expected;
    if (warmup) break;
    entry.rebuildMs.push(old.ms);
    entry.reuseMs.push(hot.ms);
  }
  return prepared.retainedBytes;
}
const retainedBytes = trial(0, true);
for (let i = 0; i < repeats; i++) assert.equal(trial(i, false), retainedBytes);
const results = cases.map(entry => ({
  ...entry, medianRebuildMs: median(entry.rebuildMs), medianReuseMs: median(entry.reuseMs),
}));
const report = {
  applications: ['0.18.1','0.19.0'], generator: next.calibration.generator_version,
  node: process.version, platform: process.platform, arch: process.arch, base,
  method: 'Single-threaded Node. One linked-mastoid warm-up per path. Each timed trial prepares one record, then all five montages. Rebuild synthesizes separately for each montage. Both include the Fz comparison. No rendering, periodogram, transfer or scheduling.',
  digest: 'SHA-256 over little-endian Float64 raw, decimated DC, decimated HP (each scalp channels in order), then guarded Fz raw and filtered samples. Both paths matched byte for byte in every trial.',
  repeats, retainedBytes, prepareMs, medianPrepareMs: median(prepareMs),
  medianRebuildMs: median(results.map(x => x.medianRebuildMs)),
  medianReuseMs: median(results.map(x => x.medianReuseMs)),
  cases: results,
};
const output = JSON.stringify(report, null, 2) + '\n';
if (flag) writeFileSync(new URL('reference-benchmark.json', import.meta.url), output);
process.stdout.write(output);
