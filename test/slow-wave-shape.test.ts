import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeState } from '../src/core/generators/compose.ts';
import { replayEventWaveform, synthesizeGraphoelements } from '../src/core/generators/graphoelements.ts';
import { phaseRamp } from '../src/core/generators/respiration.ts';
import { N3_MODEL } from '../src/core/generators/slowWaveModel.ts';
import { balancedSlowWave, type BalancedSlowWaveShape } from '../src/core/generators/slowWaveShape.ts';
import { provisionalValue, scalarValue } from '../src/core/registry.ts';
import type { GeneratedEvent } from '../src/core/types/event.ts';

const fs = scalarValue('fs');
const shape: BalancedSlowWaveShape = {
  version: 'balanced-v1', riseFraction: 0.4, negativeFraction: 0.4, signedAreaUvS: 0,
};

// Measure the voltage samples directly. No generator timing or landmark helpers.
function measure(wave: Float64Array) {
  const min = Math.min(...wave), max = Math.max(...wave);
  const trough = wave.indexOf(min), peak = wave.indexOf(max);
  return {
    trough, peak,
    negative: wave.filter(v => v < 0).length,
    area: wave.reduce((sum, v) => sum + v, 0) / fs,
    pp: max - min,
  };
}

test('balanced-v1 independently controls rise, negative duration, area and peak-to-peak voltage', () => {
  for (const n of [211, 256, 257, 333, 426]) {
    for (const negativeFraction of [0.28, 0.4, 0.65]) {
      for (const riseFraction of [0.35, 0.4, 0.62]) {
        const x = balancedSlowWave(n, 153, { ...shape, riseFraction, negativeFraction });
        const { trough, peak, negative, area, pp } = measure(x);
        assert.equal(negative, Math.round(n * negativeFraction));
        assert.equal(peak - trough, Math.round(n * riseFraction));
        assert.ok(Math.abs(area) < 1e-10);
        assert.ok(Math.abs(pp - 153) < 1e-10);
        assert.ok(x.every((v, i) => i < negative ? v < 0 : v > 0));
        assert.ok(Math.abs(x[0]!) < 0.5 && Math.abs(x[n - 1]!) < 0.5);
        for (let i = 1; i < n; i++) {
          assert.ok(i > trough && i <= peak ? x[i]! > x[i - 1]! : x[i]! < x[i - 1]!);
        }
      }
    }
  }
});

test('invalid shapes fail even with zero events and undersampled cycles are rejected', () => {
  for (const patch of [
    { version: 'unknown' }, { riseFraction: 0 }, { riseFraction: Number.NaN },
    { negativeFraction: 1 }, { negativeFraction: Infinity }, { signedAreaUvS: 1 },
  ]) {
    const invalid = { ...shape, ...patch } as BalancedSlowWaveShape;
    assert.throws(() => synthesizeGraphoelements(1, 'n3', fs, fs,
      { slowOscRatePerMin: 0, slowWaveShape: invalid }), /Invalid balanced/);
  }
  assert.throws(() => composeState(1, 'n2', fs, fs, { slowWaveShape: shape }), /requires N3/);
  assert.throws(() => balancedSlowWave(3, 80, shape), /Insufficient/);
  assert.throws(() => balancedSlowWave(fs, 80, { ...shape, riseFraction: 0.001 }), /Insufficient/);
  assert.throws(() => balancedSlowWave(fs, -1, shape), /voltage/);
});

function draws(event: GeneratedEvent) {
  const { id, type, duration, amplitude, inclusionTag, projection } = event;
  const { weights, delaySamples, waveformRng } = projection;
  return { id, type, duration, amplitude, inclusionTag, weights, delaySamples, waveformRng };
}

test('default retains the historical lobe warp, half-period rise and unmodified event metadata', () => {
  const run = synthesizeGraphoelements(73201, 'n3', fs * 90, fs);
  const slow = run.events.filter(e => e.type === 'slow_oscillation');
  assert.ok(slow.length > 0);
  for (const e of slow) {
    assert.ok(!('soShapeVersion' in e.params));
    const wave = replayEventWaveform(e);
    const { trough, peak, negative, area } = measure(wave);
    assert.ok(Math.abs(peak - trough - wave.length / 2) <= 1);
    assert.ok(Math.abs(negative - wave.length * 0.4) <= 1);
    assert.ok(area > 0);
    assert.equal(e.params.respMarkerOffsetS, e.duration * 0.4 / 2);
  }
});

test('retimed N3 uses measured troughs and peaks and keeps independent draws and train semantics', () => {
  const n = fs * 420;
  const phase = phaseRamp(n, 0.25, fs);
  for (const model of [{}, { slowModel: N3_MODEL }]) {
    for (const respiratoryEventCoupling of [false, true]) {
      const opts = { ...model, respirationPhase: phase, respiratoryEventCoupling, spindleFastFraction: 1 };
      const legacy = synthesizeGraphoelements(73201, 'n3', n, fs, opts);
      const run = synthesizeGraphoelements(73201, 'n3', n, fs, { ...opts, slowWaveShape: shape });
      assert.deepEqual(run.events.map(draws), legacy.events.map(draws));
      const slow = run.events.filter(e => e.type === 'slow_oscillation');
      const fast = run.events.filter(e => e.type === 'spindle_fast');
      assert.ok(slow.length > 30 && fast.length > 10);
      if ('slowModel' in model) assert.ok(slow.some(e => e.params.trainFollower === 1));
      for (const [i, e] of slow.entries()) {
        const { trough, peak } = measure(replayEventWaveform(e));
        assert.equal(e.params.respMarkerOffsetS, trough / fs);
        assert.equal(e.params.peakOffsetS, peak / fs);
        const downstate = e.projection.startSample + trough;
        assert.equal(e.params.respPhase, phase[downstate]);
        if (e.params.trainFollower) {
          assert.equal(e.params.respCoupled, 0);
          assert.equal(e.params.respHazardKappa, 0);
          const prior = slow[i - 1]!;
          assert.ok(Math.abs(e.onset - prior.onset - prior.duration) < 1e-10);
        } else if (respiratoryEventCoupling) {
          assert.equal(e.params.respCoupled, 1);
          assert.ok(downstate < n);
        }
      }
      for (const e of fast) {
        const so = slow[e.params.soAnchorOrdinal!]!;
        const { peak } = measure(replayEventWaveform(so));
        const upstate = so.projection.startSample + peak;
        const centre = e.projection.startSample + (e.projection.sampleCount - 1) / 2;
        const offset = e.params.soEnvelopePhaseRad!;
        assert.ok(upstate < n && centre < n);
        assert.ok(Math.abs(offset - provisionalValue('so_spindle_pref_phase')) <=
          (1 - provisionalValue('so_spindle_strength')) * Math.PI);
        assert.ok(Math.abs(centre - upstate - offset * so.duration * fs / (2 * Math.PI)) <= 0.5);
        assert.equal(e.params.respPhase, phase[e.projection.startSample]);
      }
    }
  }
});

test('unobserved extrema supply neither a fabricated phase nor a fast spindle anchor', () => {
  for (const n of [fs / 2, fs / 8]) {
    const { events } = synthesizeGraphoelements(7, 'n3', n, fs, {
      slowWaveShape: shape, respirationPhase: phaseRamp(n, 0.25, fs),
      respiratoryEventCoupling: true, spindleFastFraction: 1, slowOscRatePerMin: 120,
    });
    const waves = events.filter(e => e.type === 'slow_oscillation');
    if (n === fs / 2) {
      assert.ok(waves.length > 0 && waves.every(e => e.params.respCoupled === 1));
      assert.ok(waves.every(e => e.projection.startSample + measure(replayEventWaveform(e)).peak >= n));
      const spindle = events.find(e => e.type === 'spindle_fast')!;
      assert.equal(spindle.params.soAnchorOrdinal, undefined);
      assert.equal(spindle.params.respCoupled, 0);
      assert.equal(spindle.params.respHazardKappa, 0);
    } else {
      assert.ok(waves.length > 0 && waves.every(e => e.params.respCoupled === 0));
      assert.ok(waves.every(e => e.params.respPhase === undefined));
    }
  }
});

test('serialized balanced events replay the projected full-minus-muted recording', () => {
  const n = fs * 60;
  const opts = { slowWaveShape: shape, spectralModel: 'hmc-v4', spindleFastFraction: 1 } as const;
  const on = composeState(73201, 'n3', n, fs, opts);
  const off = composeState(73201, 'n3', n, fs, { ...opts, suppressGraphoelements: true });
  assert.deepEqual(on.truth.slowWaveShape, shape);
  assert.deepEqual(on.events, off.events);
  const events: GeneratedEvent[] = JSON.parse(JSON.stringify(on.events));
  const first = events.find(e => e.type === 'slow_oscillation')!;
  assert.equal(first.params.soShapeVersion, 1);
  assert.throws(() => replayEventWaveform({ ...first, params: { ...first.params, soShapeVersion: 2 } }),
    /Invalid slow-wave/);
  const replay = on.channels.map(() => new Float64Array(n));
  for (const e of events) {
    const wave = replayEventWaveform(e), p = e.projection;
    for (const [c, weight] of p.weights.entries()) {
      const start = p.startSample + p.delaySamples[c]!;
      const x = replay[c]!;
      for (let i = 0; i < wave.length && start + i < n; i++) {
        x[start + i] = x[start + i]! + weight * wave[i]! * on.truth.graphoelementGain;
      }
    }
  }
  for (const [c, x] of replay.entries()) {
    assert.ok(x.every((v, i) => Math.abs(on.channels[c]![i]! - off.channels[c]![i]! - v) < 1e-10));
  }
});
