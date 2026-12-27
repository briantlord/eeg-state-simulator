import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { compareFixed, type ComparisonSpec } from '../src/analysis/fixed-comparison.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { GENERATOR_VERSION, scalarValue } from '../src/core/registry.ts';
import { releasedOptions, RELEASE_CALIBRATION } from '../src/core/release.ts';
import { encodeSignal } from '../src/io/epoch_dir.ts';
import {
  comparisonCsv, comparisonReport, rawLeadBytes, recordingIdentity, type FixedRecipe,
} from '../src/ui/fixed-export.ts';

const recipe: FixedRecipe = {
  state: 'n3', seed: 19, durationS: 30, compose: { spectralModel: 'individual-v8', participantSeed: 0 },
};
const fs = scalarValue('fs');
const n = fs * recipe.durationS;
const record = composeState(recipe.seed, recipe.state, n, fs, releasedOptions(recipe.compose));
const spec: ComparisonSpec = {
  reference: 'average', channel: 'Fz', highpassA: null, highpassB: 1, start: 1, end: n - 1,
};
const data = compareFixed(record, spec);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('fixed record digest matches the complete 21-lead CLI layout and survives the export transfer', async () => {
  const identity = await recordingIdentity(record, recipe);
  const bytes = rawLeadBytes(record);
  const expected = encodeSignal(record.channels);
  assert.ok(expected.equals(bytes));
  assert.equal(identity.rawSha256, sha(expected));
  assert.deepEqual(identity.recipe, recipe);
  assert.deepEqual(identity.channelOrder, ALL_CHANNELS);
  assert.equal(identity.layout.id, 'eeg-f64le-channel-sample-v1');
  assert.equal(identity.sampleCount, n);
  assert.equal(identity.fs, fs);
  assert.equal(identity.generatorVersion, GENERATOR_VERSION);
  assert.deepEqual(identity.fingerprint, RELEASE_CALIBRATION.fingerprint);
  assert.equal(identity.activeParticipantSeed, 0);
  assert.deepEqual(identity.resolvedOptions, releasedOptions(recipe.compose));
  structuredClone(bytes, { transfer: [bytes.buffer] });
  assert.equal(bytes.byteLength, 0);
  assert.ok(expected.equals(rawLeadBytes(record)));
  await assert.rejects(recordingIdentity(record, { ...recipe, durationS: 600 }), /inconsistent/);
  assert.throws(() => rawLeadBytes({ ...record, channels: record.channels.slice(1) }), /montage/);
});

test('retained CSV columns exactly reconstruct report digests including signed zero and nonzero crop offsets', async () => {
  const id = await recordingIdentity(record, recipe);
  const result = { ...data, belt: data.belt.slice() };
  result.belt[0] = -0;
  const report = await comparisonReport(id, spec, result);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.deepEqual(report, await comparisonReport(id, spec, result));
  assert.equal(report.recording.rawSha256, id.rawSha256);
  assert.equal(report.interval.start, result.start);
  assert.equal(report.interval.end, result.end);
  assert.ok(report.interval.start > spec.start && report.interval.end < spec.end);
  assert.equal(report.a.sha256, report.rawSha256);
  assert.notEqual(report.b.sha256, report.rawSha256);
  assert.equal(report.order, result.order);
  assert.equal(report.b.recoveredUv, result.b.recoveredUv);
  assert.equal(report.a.isolatedUv, report.injectedUv);
  const csv = comparisonCsv(result);
  assert.ok(csv.endsWith('\n'));
  const [header, ...rows] = csv.trimEnd().split('\n');
  assert.equal(header, 'sample,time_s,raw_uv,a_uv,b_uv,belt_au,phase_rad');
  assert.equal(header, report.csv.header);
  assert.equal(rows.length, report.interval.sampleCount);
  const columns = [result.raw, result.a.samples, result.b.samples, result.belt, result.phase];
  const buffers = columns.map(() => Buffer.alloc(rows.length * 8));
  for (const [i, line] of rows.entries()) {
    const [sample, time, ...values] = line.split(',').map(Number);
    assert.equal(sample, i + result.start);
    assert.equal(time, sample! / fs);
    assert.equal(values.length, columns.length);
    for (const [col, value] of values.entries()) {
      assert.equal(value, columns[col]![i]);
      buffers[col]!.writeDoubleLE(value, i * 8);
    }
  }
  assert.deepEqual(buffers.map(sha), [
    report.rawSha256, report.a.sha256, report.b.sha256, report.beltSha256, report.phaseSha256,
  ]);
});

test('inconsistent bounds, mismatched filters and invalid numbers are never serialized as measurements', async () => {
  const id = await recordingIdentity(record, recipe);
  const truncated = { ...data, raw: data.raw.subarray(1) };
  assert.throws(() => comparisonCsv(truncated), /shared sample interval/);
  await assert.rejects(comparisonReport(id, spec, truncated), /shared sample interval/);
  await assert.rejects(comparisonReport(id, { ...spec, highpassB: null }, data), /do not match/);
  await assert.rejects(comparisonReport(id, spec, { ...data, injectedUv: NaN }), /Nonfinite/);
  const invalid = { ...data, phase: data.phase.slice() };
  invalid.phase[1] = Infinity;
  assert.throws(() => comparisonCsv(invalid), /nonfinite/);
  await assert.rejects(comparisonReport(id, spec, invalid), /nonfinite/);
});
