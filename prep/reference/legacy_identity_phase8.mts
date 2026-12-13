/**
 * Compare a trusted, extracted 0.18.0 source tree with the current release.
 * Both implementations run on the same host and use their own calibrated profile.
 * Example from the project root:
 * node --experimental-strip-types --no-warnings prep/reference/legacy_identity_phase8.mts PATH_TO_0.18.0
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { endianness } from 'node:os';
import type { StateId } from '../../src/core/types/state.ts';

const command = 'node --experimental-strip-types --no-warnings prep/reference/legacy_identity_phase8.mts PATH_TO_0.18.0';
if (process.argv.length !== 3) throw new Error('Usage: ' + command);
const root = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const prior = realpathSync(process.argv[2]!);
assert.notEqual(prior, root, 'Provide a separate extracted 0.18.0 source tree');
const versions = ['0.18.0', '0.18.1'] as const;
const models = ['reference', 'hmc-v3', 'hmc-v4', 'regional-v5', 'traveling-v6', 'adaptive-v7', 'individual-v8'] as const;
const seed = 80001, seconds = 90;
const participants = [0, 75401];
assert.equal(endianness(), 'LE', 'This test hashes little-endian Float64 samples');

async function measure(dir: string, version: string) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'eeg-state-simulator');
  assert.equal(pkg.version, version);
  // Each dynamic import resolves the module graph relative to that checkout.
  const load = (path: string) => import(pathToFileURL(join(dir, path)).href);
  const { composeState }: typeof import('../../src/core/generators/compose.ts') =
    await load('src/core/generators/compose.ts');
  const { releasedOptions, RELEASE_CALIBRATION, RELEASE_PROFILE_ID }: typeof import('../../src/core/release.ts') =
    await load('src/core/release.ts');
  const { modelFingerprint }: typeof import('../../src/io/provenance.ts') = await load('src/io/provenance.ts');
  const { STATE_IDS }: typeof import('../../src/core/types/state.ts') = await load('src/core/types/state.ts');
  const { GENERATOR_VERSION, scalarValue }: typeof import('../../src/core/registry.ts') = await load('src/core/registry.ts');
  const { ALL_CHANNELS }: typeof import('../../src/core/generators/projection.ts') =
    await load('src/core/generators/projection.ts');
  assert.equal(GENERATOR_VERSION, version);
  const fingerprint = modelFingerprint();
  assert.deepEqual(fingerprint, RELEASE_CALIBRATION.fingerprint, 'Stale calibration for ' + version);
  const fs = scalarValue('fs');
  const sha256: Record<string, string> = {}, truth_sha256: Record<string, string> = {};

  function record(state: StateId, model: typeof models[number], participantSeed?: number) {
    const options = releasedOptions({
      ...(model !== 'reference' ? { spectralModel: model } : {}),
      ...(participantSeed !== undefined ? { participantSeed } : {}),
    });
    const run = composeState(seed, state, seconds * fs, fs, options);
    const key = model + '_' + state + (participantSeed === undefined ? '' : '_participant_' + participantSeed);
    assert.equal(run.channels.length, ALL_CHANNELS.length);
    const hash = createHash('sha256');
    for (const x of [...run.channels, run.ecg, run.respirationBelt, run.respirationPhase]) {
      assert.equal(x.length, seconds * fs);
      assert.ok(x.every(Number.isFinite));
      hash.update(Buffer.from(x.buffer, x.byteOffset, x.byteLength));
    }
    sha256[key] = hash.update(JSON.stringify(run.events)).digest('hex');
    truth_sha256[key] = createHash('sha256')
      .update(JSON.stringify({ truth: run.truth, rPeaks: run.rPeaks })).digest('hex');
  }

  for (const model of models) for (const state of STATE_IDS) record(state, model);
  for (const model of ['regional-v5', 'traveling-v6', 'adaptive-v7', 'individual-v8'] as const) {
    for (const p of participants) record('n3', model, p);
  }
  assert.equal(Object.keys(sha256).length, 50);
  return {
    fingerprint,
    results: { seed, seconds, fs, channels: ALL_CHANNELS, profile: RELEASE_PROFILE_ID, sha256, truth_sha256 },
  };
}

const before = await measure(prior, versions[0]);
const after = await measure(root, versions[1]);
assert.deepEqual(after.results, before.results, 'Legacy waveforms, events or injected truth changed');
const priorPanel = JSON.parse(readFileSync(join(root, 'docs/validation/0.18.0/identity.json'), 'utf8'));
assert.deepEqual(before.fingerprint, priorPanel.fingerprints[versions[0]], 'Unexpected 0.18.0 release fingerprint');
const archive = Object.entries(priorPanel.sha256);
assert.equal(archive.length, 42);
assert.deepEqual(Object.keys(priorPanel.truth_sha256).sort(), Object.keys(priorPanel.sha256).sort());
const report = {
  versions, command,
  instructions: 'Replace PATH_TO_0.18.0 with the root of a trusted extracted 0.18.0 release. Run from 0.18.1.',
  platform: process.platform, arch: process.arch, node: process.version,
  fingerprints: { [versions[0]]: before.fingerprint, [versions[1]]: after.fingerprint },
  data: 'SHA-256 over contiguous little-endian Float64 EEG channels in order, ECG, respiratory belt, respiratory phase, UTF-8 JSON events',
  truth_data: 'SHA-256 over UTF-8 JSON {truth, rPeaks} returned by composeState',
  matched_records: Object.keys(after.results.sha256).length,
  // The older archived hashes can differ across platforms. The paired assertion above is always local.
  prior_archive: {
    cases: archive.length,
    matched: archive.filter(([key, hash]) => before.results.sha256[key] === hash).length,
    matched_truth: archive.filter(([key]) => before.results.truth_sha256[key] === priorPanel.truth_sha256[key]).length,
  },
  ...after.results,
};
const directory = join(root, 'prep/out/phase8');
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, 'identity.json'), JSON.stringify(report, null, 2) + '\n');
console.log('Verified ' + report.matched_records + ' legacy comparisons. Wrote prep/out/phase8/identity.json.');
