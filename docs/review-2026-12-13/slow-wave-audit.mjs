/**
 * Offline diagnostic, run from the repository root.
 * node --experimental-strip-types docs/review-2026-12-13/slow-wave-audit.mjs
 * Add --write to refresh only the adjacent JSON summary.
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { GENERATOR_VERSION, bandEdges, scalarValue, provisionalValue } from '../../src/core/registry.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { composeState, releasedInfraSlowTemporalConfig } from '../../src/core/generators/compose.ts';
import { synthesizeRespiration, chiModulation } from '../../src/core/generators/respiration.ts';
import { synthesizeGraphoelements, replayEventWaveform } from '../../src/core/generators/graphoelements.ts';
import { synthesizeInfraSlow, scaleInfraSlowSource } from '../../src/core/generators/infraslow.ts';
import { modesOf, weightsFor, CHANNELS } from '../../src/core/generators/projection.ts';
import { N3_MODEL } from '../../src/core/generators/slowWaveModel.ts';
import { welch } from '../../src/analysis/psd.ts';

const fs = scalarValue('fs');
const n = 512 * fs;
const release = releasedOptions();
const gain = 10 ** (release.snrDb / 20);
const r = scalarValue('so_rdsym');
const front = CHANNELS.indexOf('Fz');
const bands = { isf1: bandEdges('isf1_band'), isf2: bandEdges('isf2_band') };
const amplitude = provisionalValue('isf_cortical_rms_nrem');
const drivers = modesOf('isf_frontomedial');
assert.ok(front >= 0 && CHANNELS.length === 19);
assert.ok(release.eventRespirationCoupling && release.chiModulation && release.infraSlowCortical);
assert.ok((n & (n - 1)) === 0, 'Single full-record FFT requires a power of two');

function mean(x) {
  return x.reduce((a, b) => a + b, 0) / x.length;
}

function median(values) {
  const x = [...values].sort((a, b) => a - b);
  assert.ok(x.length && x.every(Number.isFinite));
  return (x[(x.length - 1) >> 1] + x[x.length >> 1]) / 2;
}

// The released SO projection adds per-electrode delays, so reference AFTER projection.
function addEvent(out, e, waveform) {
  const { weights, delaySamples, startSample } = e.projection;
  for (let c = 0; c < CHANNELS.length; c++) {
    const weight = weights[c] * gain * ((c === front ? 1 : 0) - 1 / CHANNELS.length);
    const onset = startSample + delaySamples[c];
    for (let i = Math.max(0, -onset); i < waveform.length && onset + i < out.length; i++) {
      out[onset + i] += weight * waveform[i];
    }
  }
}

function schedule(seed, samples, phase, fitted) {
  return synthesizeGraphoelements(seed, 'n3', samples, fs, {
    respirationPhase: phase,
    respiratoryEventCoupling: release.eventRespirationCoupling,
    ...(fitted ? { slowModel: N3_MODEL } : {}),
  }).events;
}

// For two short records, compare every replayed event to the complete release
// with and without event voltage. Keep the event schedule in both arms.
function verifyReplay(fitted) {
  const seed = 1, samples = 30 * fs;
  const options = fitted ? { spectralModel: 'individual-v8', participantSeed: 78501 } : {};
  const full = composeState(seed, 'n3', samples, fs, releasedOptions(options));
  const muted = composeState(seed, 'n3', samples, fs,
    releasedOptions({ ...options, suppressGraphoelements: true }));
  const events = schedule(seed, samples, full.respirationPhase, fitted);
  assert.deepEqual(full.events, events);
  assert.deepEqual(muted.events, events);
  assert.ok(events.some(e => e.type === 'slow_oscillation'));
  assert.equal(full.truth.graphoelementGain, gain);
  const replay = new Float64Array(samples);
  for (const e of events) addEvent(replay, e, replayEventWaveform(e));
  let error = 0;
  for (let i = 0; i < samples; i++) {
    const differences = CHANNELS.map((_, c) => full.channels[c][i] - muted.channels[c][i]);
    error = Math.max(error, Math.abs(differences[front] - mean(differences) - replay[i]));
  }
  assert.ok(error < 1e-9);
  assert.deepEqual(full.truth.infraSlow.sourceModes.map(m => m.sourceId), drivers);
  assert.ok(full.truth.infraSlow.sourceModes.every(m => m.requestedAdditiveRmsUv === amplitude));
  return { seed, seconds: samples / fs, events: events.length, maxAbsErrorUv: error };
}

function bandPowers(signal) {
  const { freqs, power } = welch(signal, fs, n, 0);
  const result = {};
  for (const [name, { lo, hi }] of Object.entries(bands)) {
    let total = 0;
    for (let i = 0; i < freqs.length; i++) {
      if (freqs[i] >= lo && freqs[i] < hi) total += power[i];
    }
    result[name] = total * fs / n;
  }
  return result;
}

// The additive ISF path is not scaled by the gain applied to events.
// Its projections are instantaneous, so reference the loadings directly.
function additivePower(seed) {
  const config = releasedInfraSlowTemporalConfig();
  const source = synthesizeInfraSlow(seed, drivers, n, config, fs);
  const out = new Float64Array(n);
  for (const id of drivers) {
    const weights = weightsFor(id);
    const loading = weights[front] - mean(weights.slice(0, CHANNELS.length));
    const { signal } = scaleInfraSlowSource(source[id], amplitude, config.isf1VarianceFraction);
    for (let i = 0; i < n; i++) out[i] += loading * signal[i];
  }
  return bandPowers(out);
}

function slowWaves(fitted, additive) {
  const rise = [], area = [], negative = [], emitted = [], symmetric = [];
  for (let seed = 1; seed <= additive.length; seed++) {
    const { phase } = synthesizeRespiration(seed, n, 'n3', fs);
    const out = new Float64Array(n), control = new Float64Array(n);
    for (const e of schedule(seed, n, phase, fitted)) {
      if (e.type !== 'slow_oscillation') continue;
      const x = replayEventWaveform(e);
      const minAt = x.indexOf(Math.min(...x)), maxAt = x.indexOf(Math.max(...x));
      rise.push((maxAt - minAt) / x.length);
      negative.push(x.filter(v => v < 0).length / x.length);
      area.push(mean(x) / e.amplitude);
      addEvent(out, e, x);
      // Isolate waveform shape only. A symmetric cycle retains the event onset,
      // duration, nominal amplitude and electrode delays, but moves the extrema.
      const balanced = x.map((_, i) => -e.amplitude * Math.sin(2 * Math.PI * (i + 0.5) / x.length));
      addEvent(control, e, balanced);
    }
    emitted.push(bandPowers(out));
    symmetric.push(bandPowers(control));
  }
  const comparison = {};
  for (const k of Object.keys(bands)) {
    const ratio = emitted.map((record, i) => record[k] / additive[i][k]);
    comparison[k] = {
      medianSoPowerUv2: median(emitted.map(record => record[k])),
      medianAdditivePowerUv2: median(additive.map(record => record[k])),
      medianPairedRatio: median(ratio),
      seedsSoGreaterThanAdditive: ratio.filter(value => value > 1).length,
      medianSymmetricPowerUv2: median(symmetric.map(record => record[k])),
      medianSymmetricPairedRatio: median(symmetric.map((record, i) => record[k] / additive[i][k])),
    };
  }
  return {
    replayCheck: verifyReplay(fitted),
    sourceEvents: rise.length,
    medianRiseFraction: median(rise),
    medianNegativeFraction: median(negative),
    medianSignedMeanOverAmplitude: median(area),
    comparison,
  };
}

// The zero-mean claim is over angle. Test the actual sample-weighted driver
// against a complete-breath, uniform-angle control using the same depths.
function phaseDwell(state) {
  const raw = [], complete = [], uniform = [], dwell = [];
  for (let seed = 1; seed <= 30; seed++) {
    const { phase, depth, breaths } = synthesizeRespiration(seed, 300 * fs, state, fs);
    const offset = chiModulation(phase, 0, state, undefined, undefined, depth);
    const balanced = new Float64Array(phase.length);
    let stop = 0;
    for (const breath of breaths) {
      const m = breath.durationSamples;
      if (stop + m > phase.length) break;
      for (let i = 0; i < m; i++) balanced[stop + i] = -Math.PI + 2 * Math.PI * i / m;
      stop += m;
    }
    const control = chiModulation(balanced.subarray(0, stop), 0, state,
      undefined, undefined, depth.subarray(0, stop));
    raw.push(mean(offset));
    complete.push(mean(offset.subarray(0, stop)));
    uniform.push(mean(control));
    let beforePeak = 0;
    for (let i = 0; i < stop; i++) if (phase[i] < 0) beforePeak++;
    dwell.push(beforePeak / stop);
  }
  return {
    medianFullRecordShift: median(raw),
    medianCompleteBreathsShift: median(complete),
    medianFractionBeforePeak: median(dwell),
    maxAbsUniformPhaseShift: Math.max(...uniform.map(Math.abs)),
  };
}

const additive = Array.from({ length: 24 }, (_, i) => additivePower(i + 1));
const report = {
  generator: GENERATOR_VERSION, samplingHz: fs,
  slowWaves: {
    seedsInclusive: [1, additive.length], seconds: n / fs,
    source: 'N3. Full isolated event waveforms before record clipping for morphology. Clipped record at Fz minus 19-channel scalp mean for spectral power.',
    estimator: 'One mean-removed Hann periodogram per seed. Bands include lower and exclude upper endpoints. Ratios are paired within seed before taking the median.',
    limitations: 'Isolated SO and additive ISF powers exclude cross terms, background, other events and ISF modulation. They are not fractions of summed EEG. Symmetric controls change extrema timing. One derivation and synthetic data only.',
    bandsHz: bands, eventGain: gain, additiveModeRmsTargetUv: amplitude, additiveModes: drivers,
    registeredRiseFraction: r,
    analyticRiseFraction: (1 + r) / 2 - r / 2,
    analyticSignedMeanOverAmplitude: 2 * (1 - 2 * r) / Math.PI,
    reference: slowWaves(false, additive),
    sharedN3ScheduleV4ThroughV8: slowWaves(true, additive),
  },
  respiratoryDwell: {
    seedsInclusive: [1, 30], seconds: 300, modulationDepth: provisionalValue('chi_mod_depth'),
    measure: 'Clock-time mean shift in requested exponent at unit spatial loading, before filtering. Synthetic breathing only. The control retains complete breath durations and depths but traverses angle uniformly.',
    limitations: 'The requested exponent is not the observed EEG slope. Spatial loading, filtering, normalization and other components change the response.',
    states: Object.fromEntries(['wake_eo', 'wake_ec', 'n1', 'n2', 'n3', 'rem'].map(s => [s, phaseDwell(s)])),
  },
};
const output = JSON.stringify(report, null, 2) + '\n';
if (process.argv.includes('--write')) writeFileSync(new URL('./slow-wave-audit.json', import.meta.url), output);
else process.stdout.write(output);
