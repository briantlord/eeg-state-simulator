import assert from 'node:assert/strict';
import test from 'node:test';
import { compareFixed, comparisonInterval, type ComparisonSpec } from '../src/analysis/fixed-comparison.ts';
import { chiOverTime } from '../src/analysis/coupling.ts';
import { fullRecordPeriodogram } from '../src/analysis/periodogram.ts';
import { applyReference, REFERENCE_LABEL, type ReferenceMode } from '../src/analysis/referencing.ts';
import { fitPhaseHarmonic } from '../src/core/dsp/phaseHarmonic.ts';
import { applyFilterChain, filterInterval } from '../src/core/filters/hpf.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { scalarValue } from '../src/core/registry.ts';
import { releasedOptions } from '../src/core/release.ts';

const fs = scalarValue('fs');
const n = fs * 45;
const order = scalarValue('filter_order');
const filter = (highpassHz: number | null) =>
  ({ highpassHz, lowpassHz: null, order, type: 'zeroPhase' } as const);
const spec: ComparisonSpec = {
  reference: 'linked-mastoid', channel: 'Fz', highpassA: null, highpassB: 0.5, start: 0, end: n,
};
function generate(movementArtifact: boolean) {
  return composeState(193, 'n3', n, fs, releasedOptions({
    spectralModel: 'individual-v8', participantSeed: 0, movementArtifact,
  }));
}
const record = generate(true);

test('both filters use the entire recording before cropping to matched absolute samples', () => {
  const first = filter(0.25);
  const second = filter(0.7);
  const request = { ...spec, highpassA: first.highpassHz, highpassB: second.highpassHz };
  const full = compareFixed(record, request);
  const common = filterInterval(n, first, fs);
  assert.equal(full.start, common.start);
  assert.equal(full.end, common.end);
  assert.equal(full.a.margin, common.margin);
  assert.equal(full.b.margin, filterInterval(n, second, fs).margin);

  // Neither bound is on a whole-second boundary. Identical retained samples
  // distinguish a true crop from filtering the shortened input again.
  const start = full.start + 431;
  const end = full.end - 997;
  const crop = compareFixed(record, { ...request, start, end });
  const lead = applyReference(record.channels, request.reference).channels[CHANNELS.indexOf(request.channel)]!;
  assert.deepEqual(crop.raw, lead.slice(start, end));
  assert.deepEqual(crop.phase, record.respirationPhase.slice(start, end));
  assert.deepEqual(crop.belt, record.respirationBelt.slice(start, end));
  for (const [key, chain] of [['a', first], ['b', second]] as const) {
    const expected = applyFilterChain(lead, chain, fs).slice(start, end);
    assert.deepEqual(crop[key].samples, expected);
    assert.deepEqual(crop[key].samples, full[key].samples.slice(start - full.start, end - full.start));
    assert.deepEqual(crop[key].psd, fullRecordPeriodogram(expected, fs));
    assert.equal(crop[key].recoveredUv, fitPhaseHarmonic(expected, crop.phase)!.amplitude);
  }
  assert.deepEqual(crop.a.psd.freqs, crop.b.psd.freqs);
  const swapped = compareFixed(record, { ...request, highpassA: second.highpassHz, highpassB: first.highpassHz });
  assert.deepEqual(swapped.a, full.b);
  assert.deepEqual(swapped.b, full.a);
  assert.equal(swapped.injectedUv, full.injectedUv);
});

test('isolated movement matches actual on-minus-off on every scalp lead and montage', () => {
  const off = generate(false);
  assert.deepEqual(off.respirationPhase, record.respirationPhase);
  assert.deepEqual(off.respirationBelt, record.respirationBelt);
  const delta = record.channels.map((lead, i) => lead.map((sample, j) => sample - off.channels[i]![j]!));
  for (const reference of Object.keys(REFERENCE_LABEL) as ReferenceMode[]) {
    const isolated = applyReference(delta, reference);
    for (const [i, channel] of CHANNELS.entries()) {
      const result = compareFixed(record, { ...spec, reference, channel });
      assert.deepEqual(result.raw, result.a.samples);
      assert.equal(result.injectedUv, result.a.isolatedUv);
      for (const arm of [result.a, result.b]) {
        const samples = applyFilterChain(isolated.channels[i]!, filter(arm.highpassHz), fs);
        const expected = fitPhaseHarmonic(samples.subarray(result.start, result.end), result.phase)!;
        assert.ok(Math.abs(expected.amplitude - arm.isolatedUv) < 1e-9, reference + '/' + channel);
      }
    }
  }
  const nullResult = compareFixed(off, spec);
  assert.equal(nullResult.injectedUv, 0);
  assert.equal(nullResult.a.isolatedUv, 0);
  assert.equal(nullResult.b.isolatedUv, 0);
  assert.ok(nullResult.a.recoveredUv > 0, 'background can still fit a respiratory harmonic');
  const result = compareFixed(record, spec);
  assert.ok(result.injectedUv > result.b.isolatedUv);
  assert.notEqual(result.injectedUv, result.a.recoveredUv);
});

test('exponent fit follows actual center phases across wraps, separately from nominal depth', () => {
  const win = Math.round(scalarValue('chi_est_window_s') * fs);
  const guard = filterInterval(n, filter(spec.highpassB), fs).start;
  // Position the first estimator window so its midpoint straddles a real breath boundary.
  const wrap = record.respirationPhase.findIndex((phi, i, phase) => i > guard + win / 2 && phi < phase[i - 1]!);
  assert.ok(wrap > 0);
  const result = compareFixed(record, { ...spec, start: wrap - win / 2 });
  assert.equal(result.chiDepth, record.truth.chiModDepth);
  for (const arm of [result.a, result.b]) {
    const { chi, fsEst } = chiOverTime(arm.samples, fs);
    let wraps = 0;
    const centers = chi.map((_, i) => {
      const center = i * Math.round(fs / fsEst) + win / 2;
      const left = result.phase[center - 1]!;
      let right = result.phase[center]!;
      if (right < left) {
        right += 2 * Math.PI;
        wraps++;
      }
      return (left + right) / 2;
    });
    assert.ok(wraps > 0, 'exercise phase wrap at an estimator window center');
    const expected = fitPhaseHarmonic(chi, centers)!.amplitude;
    assert.ok(arm.chi !== null && Math.abs(arm.chi - expected) < 1e-12);
  }
});

test('comparison buffers transfer independently from the fixed record and equal cutoffs agree', () => {
  const same = { ...spec, highpassA: spec.highpassB };
  const result = compareFixed(record, same);
  assert.deepEqual(result.a, result.b);
  const transferred = structuredClone(result, { transfer: [
    result.raw.buffer, result.phase.buffer, result.belt.buffer,
    ...[result.a, result.b].flatMap(arm => [arm.samples.buffer, arm.psd.freqs.buffer, arm.psd.power.buffer]),
  ] as ArrayBuffer[] });
  assert.equal(result.a.samples.length, 0);
  assert.deepEqual(compareFixed(record, same), transferred);
});

test('a silent input has zero fitted voltage and an undefined exponent, with no nonfinite output', () => {
  const channels = record.channels.map(() => new Float64Array(n));
  const truth = { ...record.truth, respArtifactAmpUv: 0, chiModDepth: 0 };
  const result = compareFixed({ ...record, channels, truth }, spec);
  for (const arm of [result.a, result.b]) {
    assert.equal(arm.recoveredUv, 0);
    assert.equal(arm.isolatedUv, 0);
    assert.equal(arm.chi, null);
    assert.ok(arm.psd.power.every(value => value === 0));
  }
});

test('invalid requests, insufficient common support and degenerate phase are never measured', () => {
  for (const bad of [
    { start: -1 }, { end: n + 1 }, { end: 3.5 }, { start: 10, end: 10 }, { end: 100 },
    { channel: 'A2' }, { reference: 'unsupported' as ReferenceMode },
    { reference: ['average'] as unknown as ReferenceMode },
    { highpassA: -1 }, { highpassB: NaN }, { highpassA: Infinity }, { highpassB: fs / 2 },
  ]) assert.throws(() => comparisonInterval(n, { ...spec, ...bad }), RangeError);
  assert.throws(() => compareFixed(record, { ...spec, highpassA: 0.005 }), /shared data/);
  assert.throws(() => compareFixed({ ...record, respirationPhase: new Float64Array(n) }, spec), /phase coverage/);
  assert.throws(() => compareFixed({ ...record, respirationBelt: new Float64Array(n - 1) }, spec), /same continuous/);
  const invalid = record.channels.map(lead => lead.slice());
  invalid[CHANNELS.indexOf('Fz')]![0] = NaN;
  assert.throws(() => compareFixed({ ...record, channels: invalid }, spec), /nonfinite/);
});
