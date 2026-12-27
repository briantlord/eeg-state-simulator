import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareFixed, type ComparisonSpec } from '../src/analysis/fixed-comparison.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { scalarValue } from '../src/core/registry.ts';
import { RELEASE_CALIBRATION, releasedOptions } from '../src/core/release.ts';
import {
  comparisonCsv, comparisonReport, rawLeadBytes, recordingIdentity, type FixedRecipe,
} from '../src/ui/fixed-export.ts';
import { replayIdentity, sameReport, validateReport } from '../src/ui/fixed-validation.ts';
import { verifyFixed } from '../tools/replay/fixed.mts';
import pkg from '../package.json' with { type: 'json' };

test('reviewed fixed archives retain their original version for replay only', () => {
  for (const name of ['report', 'crop']) {
    const file = new URL(`../docs/validation/0.20.0/${name}.json`, import.meta.url);
    const archived = JSON.parse(readFileSync(file, 'utf8'));
    validateReport(archived);
    const current = { ...archived.recording, appVersion: pkg.version, fingerprint: RELEASE_CALIBRATION.fingerprint };
    assert.equal(sameReport({ ...archived, recording: current }, archived), false);
    const original = replayIdentity(current, archived.recording.appVersion, archived.recording.fingerprint);
    assert.equal(sameReport({ ...archived, recording: original }, archived), true);
    assert.equal(current.appVersion, pkg.version);
    const hybrid = { ...archived.recording.fingerprint, registrySha256: current.fingerprint.registrySha256 };
    assert.throws(() => replayIdentity(current, archived.recording.appVersion, hybrid), /metadata/);
    assert.throws(() => validateReport({ ...archived, recording: { ...archived.recording, fingerprint: hybrid } }), /metadata/);
    for (const appVersion of ['0.19.0', '0.20.1', '0.21.1', '0.22.1', '0.23.1', '99.0.0', '', null, ['0.20.0']]) {
      assert.throws(() => validateReport({ ...archived, recording: { ...current, appVersion } }), /version/);
    }
  }
});

test('fixed replay verifies archived samples, rejects altered inputs and regenerates only on request', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'eegsim-fixed-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const json = join(dir, 'report.json'), csv = join(dir, 'samples.csv'), raw = join(dir, 'raw.f64');
  const recipe: FixedRecipe = {
    state: 'n3', seed: 0, durationS: 120,
    compose: { spectralModel: 'individual-v8', participantSeed: 0, movementArtifact: true, lineNoise: false },
  };
  const fs = scalarValue('fs');
  const record = composeState(recipe.seed, recipe.state, recipe.durationS * fs, fs, releasedOptions(recipe.compose));
  const spec: ComparisonSpec = {
    reference: 'average', channel: 'Fz', highpassA: null, highpassB: 0.1, start: fs, end: 60 * fs,
  };
  const matched = compareFixed(record, spec);
  const r = await comparisonReport(await recordingIdentity(record, recipe), spec, matched);
  const reordered = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(r).reverse())));
  reordered.recording.recipe.seed = -0;
  validateReport(reordered);
  assert.equal(sameReport(r, reordered), true);
  assert.equal(sameReport(r, { ...r, b: { ...r.b, recoveredUv: r.b.recoveredUv + 1e-12 } }), false);
  assert.equal(sameReport(r, { ...r, interpretation: { ...r.interpretation, raw: 'different' } }), false);
  const wrongOrder = structuredClone(r);
  wrongOrder.recording.channelOrder.reverse();
  assert.equal(sameReport(r, wrongOrder), false);
  assert.throws(() => validateReport(wrongOrder), /metadata/);
  Object.defineProperty(reordered.recording.recipe.compose, '__proto__', { enumerable: true, value: {} });
  assert.equal(sameReport(r, reordered), false);
  assert.throws(() => validateReport(reordered), /unsupported option/);
  assert.equal(sameReport(r, JSON.parse('null')), false);
  const cyclic = JSON.parse(JSON.stringify(r));
  cyclic.extra = cyclic;
  assert.equal(sameReport(cyclic, cyclic), false);
  const save = (report: unknown) => writeFileSync(json, JSON.stringify(report));
  save(r);
  const rows = comparisonCsv(matched);
  const bytes = rawLeadBytes(record);
  writeFileSync(csv, rows);
  writeFileSync(raw, bytes);

  assert.deepEqual(await verifyFixed([json]), ['report structure and settings']);
  assert.equal((await verifyFixed([json, raw])).length, 2);
  const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings',
    'tools/replay/fixed.mts', json, csv, raw, '--regenerate'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /CSV samples.*raw recording.*exact regeneration/);

  const legacy = JSON.parse(readFileSync('docs/validation/0.20.0/report.json', 'utf8')).recording.fingerprint;
  for (const appVersion of ['0.20.0', '0.21.0', '0.22.0', '0.23.0', '1.1.0']) {
    const fingerprint = appVersion === '1.1.0' ? {
      ...r.recording.fingerprint,
      implementationSha256: 'ee95ad439290a5df4bc71196cf453cc01bee1c1b6379c1934fb44c99977fd3bc',
    } : legacy;
    const archived = { ...r, recording: { ...r.recording, appVersion, fingerprint } };
    save(archived);
    assert.ok((await verifyFixed([json, csv, raw, '--regenerate'])).includes('exact regeneration'));
    save({ ...archived, b: { ...r.b, recoveredUv: r.b.recoveredUv + 1e-12 } });
    await assert.rejects(verifyFixed([json, '--regenerate']), /Regeneration mismatch/);
  }
  save({ ...r, spec: { ...spec, channel: 'Pz' } });
  await assert.rejects(verifyFixed([json, raw]), /derivation/);
  save({ ...r, b: { ...r.b, recoveredUv: r.b.recoveredUv + 1 } });
  await assert.rejects(verifyFixed([json, csv]), /amplitude/);
  save({ ...r, interval: { ...r.interval, end: r.interval.end + 1 } });
  await assert.rejects(verifyFixed([json]), /interval/);
  save({ ...r, estimators: { ...r.estimators, chi: { ...r.estimators.chi, hopS: 0 } } });
  await assert.rejects(verifyFixed([json]), /Estimator/);
  const altered = { ...recipe, compose: { ...recipe.compose, respirationOverride: {} } };
  save({ ...r, recording: { ...r.recording, recipe: altered } });
  await assert.rejects(verifyFixed([json, '--regenerate']), /unsupported option/);
  save(r);

  bytes[0] = bytes[0]! ^ 1;
  writeFileSync(raw, bytes);
  await assert.rejects(verifyFixed([json, raw]), /digest/);
  writeFileSync(csv, rows.replace(/\n\d+,/, '\n0,'));
  await assert.rejects(verifyFixed([json, csv]), /sample or time/);
  writeFileSync(csv, rows.replace(/(\n\d+,[^,]+,)[^,]+,/, (_, prefix) => prefix + '99999,'));
  await assert.rejects(verifyFixed([json, csv]), /digest/);
});
