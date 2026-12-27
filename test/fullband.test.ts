import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fullRecordPeriodogram,
  hybridLowNperseg,
  hybridSpectrum,
} from '../src/render/spectrum.ts';
import { welch } from '../src/analysis/psd.ts';
import { bandEdges, scalarValue, enumValue, uiDomain } from '../src/core/registry.ts';
import {
  buildFullBandOverview, fullBandComparison, prepareFullBandRecording,
  referenceFullBandRecording, type FullBandOptions,
} from '../src/ui/fullband.ts';
import { applyReference, REFERENCE_LABEL, type ReferenceMode } from '../src/analysis/referencing.ts';
import { applyFilterChain, filterInterval } from '../src/core/filters/hpf.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { releasedOptions } from '../src/core/release.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';

function identicalSamples(actual: Float64Array, expected: Float64Array) {
  const bytes = (x: Float64Array) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  assert.ok(bytes(actual).equals(bytes(expected)), 'sample bytes changed');
}

// Rebuild the previous full-rate reference-then-decimate pipeline independently.
// In particular, testing against buildFullBandOverview would exercise the new code twice.
const reuseCases: FullBandOptions[] = [
  { seed: 0, state: 'wake_eo', durationS: 4.3, reference: 'as-generated',
    compose: { infraSlowCortical: false, infraSlowModulation: false } },
  { seed: 42, state: 'n2', durationS: 120, reference: 'average',
    compose: { spectralModel: 'hmc-v3' } },
  { seed: 20260728, state: 'n3', durationS: 300, reference: 'linked-mastoid',
    compose: { spectralModel: 'individual-v8', participantSeed: 78501 } },
];
for (const opts of reuseCases) {
  test(`prepared ${opts.state} record matches all full-rate montages for ${opts.durationS} s`, () => {
    const fs = scalarValue('fs'), overviewFs = scalarValue('isf_overview_rate');
    const n = Math.round(opts.durationS * fs), stride = fs / overviewFs;
    const prepared = prepareFullBandRecording(opts);
    const retained = [...prepared.rawLeads, ...prepared.lowLeads, ...prepared.highPassedLeads];
    const buffers = new Set(retained.map(channel => channel.buffer));
    assert.equal(prepared.retainedBytes, [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0));
    assert.equal(prepared.retainedBytes, ALL_CHANNELS.length * Float64Array.BYTES_PER_ELEMENT *
      (n + 2 * Math.ceil(n / stride)));

    const { channels, truth } = composeState(opts.seed, opts.state, n, fs, releasedOptions(opts.compose));
    const high = { type: 'zeroPhase' as const, order: scalarValue('filter_order'),
      highpassHz: scalarValue('isf_comparison_hpf'), lowpassHz: null };
    const both = { ...high, lowpassHz: scalarValue('isf_overview_antialias_hz') };
    const low = channels.map(x => applyFilterChain(x, { ...both, highpassHz: null }, fs));
    const hp = channels.map(x => applyFilterChain(x, both, fs));
    const decimated = (x: Float64Array) => x.filter((_, i) => i % stride === 0);
    const interval = filterInterval(n, both, fs);
    const modes = Object.keys(REFERENCE_LABEL) as ReferenceMode[];
    for (const mode of [...modes, opts.reference]) {
      const current = referenceFullBandRecording(prepared, mode);
      const raw = applyReference(channels, mode), dc = applyReference(low, mode), filtered = applyReference(hp, mode);
      assert.deepEqual(current.labels, raw.labels);
      assert.deepEqual(current.interval, interval);
      assert.deepEqual(current.comparisonSpec, high);
      assert.equal(current.hasNamedInfraSlowTruth, truth.infraSlow !== undefined);
      for (const c of raw.channels.keys()) {
        identicalSamples(current.raw[c]!, raw.channels[c]!);
        identicalSamples(current.overviewRaw[c]!, decimated(dc.channels[c]!));
        identicalSamples(current.overviewHighPassed[c]!, decimated(filtered.channels[c]!));
      }
      const comparison = fullBandComparison(current, 'Fz');
      const { start, end } = interval;
      if (end - start < fs) {
        assert.equal(comparison, null);
      } else {
        assert.ok(comparison);
        const fz = raw.channels[raw.labels.indexOf('Fz')]!;
        identicalSamples(comparison.raw, fz.subarray(start, end));
        identicalSamples(comparison.filtered, applyFilterChain(fz, high, fs).subarray(start, end));
      }
      // The worker may give away its output buffers. It must still be able to
      // return to the original montage without a detached cache or a new synthesis.
      const sent = [...current.raw, ...current.overviewRaw, ...current.overviewHighPassed];
      for (const x of sent) assert.ok(!buffers.has(x.buffer));
      structuredClone(null, { transfer: sent.map(x => x.buffer as ArrayBuffer) });
      assert.ok(retained.every(x => x.byteLength > 0));
    }
  });
}

test('full-band overview is one released record with named provisional ISF truth', () => {
  const durationS = 4;
  const overview = buildFullBandOverview({
    seed: 260825,
    state: 'wake_ec',
    durationS,
    reference: 'linked-mastoid',
    compose: {
      respirationMode: 'natural',
      movementArtifact: true,
      amplitudeModulation: true,
      chiModulation: true,
      eventRespirationCoupling: true,
      lineNoise: false,
    },
  });

  assert.equal(overview.hasNamedInfraSlowTruth, true);
  assert.equal(fullBandComparison(overview, 'Fz'), null, 'short record has no settled interval');
  assert.equal(overview.raw.length, 19);
  assert.equal(overview.overviewRaw.length, 19);
  assert.equal(overview.overviewRaw[0]!.length, durationS * scalarValue('isf_overview_rate'));
  assert.equal(overview.comparisonSpec.highpassHz, scalarValue('isf_comparison_hpf'));
  assert.equal(overview.comparisonSpec.lowpassHz, null);
  assert.equal(overview.labels.includes('Fz'), true);

  const fz = overview.labels.indexOf('Fz');
  let maxDifference = 0;
  for (let i = 0; i < overview.overviewRaw[fz]!.length; i++) {
    assert.equal(Number.isFinite(overview.overviewRaw[fz]![i]!), true);
    assert.equal(Number.isFinite(overview.overviewHighPassed[fz]![i]!), true);
    maxDifference = Math.max(
      maxDifference,
      Math.abs(overview.overviewRaw[fz]![i]! - overview.overviewHighPassed[fz]![i]!),
    );
  }
  assert.ok(maxDifference > 0, 'raw and high-passed arms must be a genuine comparison');
});

test('the continuous panel crops identical guarded intervals after full-rate filtering', () => {
  const record = buildFullBandOverview({
    seed: 260825, state: 'wake_ec', durationS: 120, reference: 'linked-mastoid',
  });
  const comparison = fullBandComparison(record, 'Fz');
  assert.ok(comparison);
  const { start, end } = record.interval;
  const channel = record.raw[record.labels.indexOf('Fz')]!;
  assert.ok(start > 0 && end < channel.length);
  assert.equal(start, channel.length - end);
  assert.deepEqual(comparison.raw, channel.subarray(start, end));
  assert.deepEqual(comparison.filtered,
    applyFilterChain(channel, record.comparisonSpec, record.fs).subarray(start, end));
  assert.equal(comparison.resolutionHz, record.fs / (end - start));
});

test('full-record spectrum reaches the low-frequency UI domain when duration supports it', () => {
  const fs = scalarValue('fs');
  const durationS = 300;
  const frequencyHz = 0.02;
  const x = Float64Array.from(
    { length: fs * durationS },
    (_, i) => Math.sin((2 * Math.PI * frequencyHz * i) / fs),
  );
  const psd = fullRecordPeriodogram(x, fs);
  const binSpacing = psd.freqs[1]! - psd.freqs[0]!;
  assert.ok(binSpacing <= 1 / durationS);
  assert.ok(binSpacing < uiDomain('isf_spectrum_range').lo);

  let peak = 1;
  for (let i = 2; i < psd.power.length; i++) {
    if (psd.power[i]! > psd.power[peak]!) peak = i;
  }
  assert.ok(Math.abs(psd.freqs[peak]! - frequencyHz) <= binSpacing);
});

test('full-band duration choices are UI choices and do not replace the validation record', () => {
  assert.deepEqual(enumValue('isf_overview_duration_options'), [120, 300, 600]);
  assert.ok(
    Math.max(...enumValue('isf_overview_duration_options').map(Number)) <
      scalarValue('isf_probe_record_length'),
  );
});

test('the live hybrid averages long windows below 1 Hz and ordinary Welch above it', () => {
  const fs = scalarValue('fs');
  const durationS = scalarValue('display_buffer_s');
  const x = Float64Array.from(
    { length: fs * durationS },
    (_, i) => Math.sin((2 * Math.PI * bandEdges('isf_band').lo * i) / fs),
  );
  const hybrid = hybridSpectrum(x, fs);
  const ordinary = welch(x, fs);

  const lowNper = hybridLowNperseg(x.length);
  assert.equal(lowNper, 8192);
  assert.equal(hybrid.freqs[1], fs / lowNper);
  assert.ok(hybrid.freqs[1]! < ordinary.freqs[1]!);
  assert.ok(hybrid.freqs.some((frequency) => frequency >= bandEdges('isf_band').lo &&
    frequency < ordinary.freqs[1]!));
  // Above the blend, the returned frequency grid is exactly ordinary Welch's sparse, heavily
  // averaged grid—not a dense periodogram that draws estimator variance as physiology.
  const blendHi = 1;
  assert.deepEqual(
    [...hybrid.freqs].filter((frequency) => frequency > blendHi),
    [...ordinary.freqs].filter((frequency) => frequency > blendHi),
  );
});
