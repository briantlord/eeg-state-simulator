/** Pair the saved production results. Timing is descriptive and never a CI threshold. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const before = read('browser-before.json');
const after = read('browser-after.json');
assert.equal(before.appVersion, '0.18.1');
assert.equal(after.appVersion, '0.19.0');
for (const field of ['browser', 'node', 'platform', 'viewport', 'deviceScaleFactor', 'version', 'cutoff', 'seed']) {
  assert.deepEqual(before[field], after[field], field);
}
function plots(data) {
  const pz = data.comparison.map(({ model, elapsed, startSample, endSample, filterStart, pzSha256 }) =>
    ({ model, elapsed, startSample, endSample, filterStart, pzSha256 }));
  const fz = [data.opening, ...data.referenceChanges].map(({ mode, fzTraceSha256, fzSpectrumSha256 }) =>
    ({ mode, fzTraceSha256, fzSpectrumSha256 }));
  assert.equal(pz.length, 3);
  assert.equal(fz.length, 6);
  assert.equal(new Set(fz.map(row => row.mode)).size, 5);
  for (const { pzSha256 } of pz) assert.match(pzSha256, /^[a-f0-9]{64}$/);
  for (const { fzTraceSha256, fzSpectrumSha256 } of fz) {
    assert.match(fzTraceSha256, /^[a-f0-9]{64}$/);
    assert.match(fzSpectrumSha256, /^[a-f0-9]{64}$/);
  }
  return { pz, fz };
}
assert.deepEqual(plots(after), plots(before));
assert.equal(after.paused.draws, 0);
for (const row of [after.opening, ...after.referenceChanges, ...after.resize]) assert.equal(row.synthesisCount, 1);

function release(report) {
  assert.equal(report.gates.length, 14);
  assert.equal(report.runtime_tier, 'all');
  const { job_id, created, gates, ...shared } = report;
  return { ...shared, gates: gates.map(({ duration_s, ...result }) => result) };
}
const gates = read('gates.json');
assert.deepEqual(release(gates), release(read('../0.18.1/gates.json')));
assert.equal(gates.generator_version, after.version);
console.log('Matched 3 Pz intervals and spectra, 6 Fz traces and spectra, and all 14 validation arms.');
console.log('Median browser reference change (ms)', before.medianReferenceReadyMs, after.medianReferenceReadyMs);
