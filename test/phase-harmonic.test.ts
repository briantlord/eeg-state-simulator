import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  bandAmplitudeCoupling,
  bandAmplitudeHarmonic,
  respiratoryCoupling,
} from '../src/analysis/coupling.ts';
import { fitPhaseHarmonic } from '../src/core/dsp/phaseHarmonic.ts';
import { synthesizeRespiration } from '../src/core/generators/respiration.ts';

const FS = 256;
const N = 300 * FS;

test('fitting the intercept separates DC from voltage modulation at unequal breath timings', () => {
  for (const fraction of [0.2, 0.5, 0.75]) {
    const phase = Float64Array.from({ length: 1000 }, (_, i) => {
      const t = i / 1000;
      return t < fraction ? Math.PI * (t / fraction - 1) : Math.PI * (t - fraction) / (1 - fraction);
    });
    for (const peak of [-2.4, 0, 1.3]) {
      const x = phase.map((p) => 17 + 2.5 * Math.cos(p - peak));
      const fit = fitPhaseHarmonic(x, phase);
      assert.ok(fit);
      assert.ok(Math.abs(fit.intercept - 17) < 1e-12);
      assert.ok(Math.abs(fit.mean - x.reduce((a, b) => a + b, 0) / x.length) < 1e-12);
      assert.ok(Math.abs(fit.maxPhase - peak) < 1e-12);
      assert.ok(Math.abs(respiratoryCoupling(x, phase) - 2.5) < 1e-12);
      assert.ok(Math.abs(fit.r2! - 1) < 1e-12);
    }
  }
});

test('RSA fit measures explained variance about the sample mean with an intercept', () => {
  // Repeated phases give unequal dwell times. Opposite errors at the same phase
  // are orthogonal to all three fitted terms, leaving one unit of error per sample.
  const phase = [0, 0, Math.PI / 2, Math.PI, -Math.PI / 2].flatMap((p) => [p, p]);
  const values = phase.map((p, i) => 7 + 3 * Math.cos(p) + 4 * Math.sin(p) + (-1) ** i);
  const fit = fitPhaseHarmonic(values, phase);
  assert.ok(fit);
  const mean = values.reduce((a, b) => a + b) / values.length;
  const total = values.reduce((sum, y) => sum + (y - mean) ** 2, 0);
  assert.ok(Math.abs(fit.amplitude - 5) < 1e-12);
  assert.ok(Math.abs(fit.r2! - (1 - values.length / total)) < 1e-12);
});

test('natural breathing creates no voltage coupling on DC or appreciable depth on a steady carrier', () => {
  const carrier = Float64Array.from({ length: N }, (_, i) => Math.sin(2 * Math.PI * 10 * i / FS));
  for (const state of ['wake_ec', 'n2', 'n3'] as const) {
    const { phase } = synthesizeRespiration(20260728, N, state, FS);
    for (const level of [0, 1]) {
      const dc = new Float64Array(N).fill(level);
      assert.equal(respiratoryCoupling(dc, phase), 0);
      assert.ok(Number.isNaN(fitPhaseHarmonic(dc, phase)!.maxPhase));
      assert.equal(fitPhaseHarmonic(dc, phase)!.r2, null);
      assert.ok(Number.isNaN(bandAmplitudeCoupling(dc, phase, 8, 12, FS)));
    }
    const depth = bandAmplitudeCoupling(carrier, phase, 8, 12, FS);
    assert.ok(depth < 0.001, state + ' steady carrier depth ' + depth);
  }
});

test('band amplitude uses the fitted baseline while still reporting the time mean', () => {
  const { phase } = synthesizeRespiration(20260728, N, 'n2', FS);
  const fits = [-Math.PI / 2, Math.PI / 2].map((peak) => {
    const carrier = phase.map((p, i) =>
      (1 + 0.4 * Math.cos(p - peak)) * Math.sin(2 * Math.PI * 10 * i / FS));
    const fit = bandAmplitudeHarmonic(carrier, phase, 8, 12, FS);
    // The bandpass and running RMS slightly attenuate the imposed envelope.
    assert.ok(Math.abs(fit.depth - 0.4) < 0.015, 'depth ' + fit.depth);
    assert.ok(Math.abs(fit.maxPhase - peak) < 0.01, 'phase ' + fit.maxPhase);
    return fit;
  });
  assert.ok(fits[1]!.meanAmplitude > fits[0]!.meanAmplitude * 1.1);
});

test('short, misaligned, nonfinite or inadequately sampled inputs are unavailable', () => {
  const phases = Float64Array.from({ length: FS }, (_, i) => 2 * Math.PI * i / FS);
  const x = phases.map((p) => Math.sin(10 * p));
  const invalid = [
    [x.slice(0, 0), phases.slice(0, 0)],
    [x.slice(0, 3), Float64Array.of(0, 2, -2)],
    [x, phases.slice(1)],
    [x, phases.map((p, i) => i === 10 ? Number.NaN : p)],
    [x.map((v, i) => i === 10 ? Infinity : v), phases],
    [x, new Float64Array(FS)],
    [x, phases.map((_, i) => i % 2 * Math.PI)],
    [x, phases.map((_, i) => i % 2 * Math.PI + i % 3 * 1e-6)],
    [x, phases.map((p) => Math.atan2(Math.sin(3 + p / 4), Math.cos(3 + p / 4)))],
  ] as const;
  for (const [values, phase] of invalid) {
    assert.equal(fitPhaseHarmonic(values, phase), null);
    assert.ok(Number.isNaN(respiratoryCoupling(values, phase)));
    assert.ok(Number.isNaN(bandAmplitudeCoupling(values, phase, 8, 12, FS)));
  }
  const short = x.slice(0, 32);
  assert.ok(Number.isNaN(bandAmplitudeCoupling(short, phases.slice(0, 32).map((p) => 8 * p), 8, 12, FS)));
  assert.ok(Number.isNaN(bandAmplitudeCoupling(x, phases, 12, 8, FS)));
  assert.ok(Number.isNaN(bandAmplitudeCoupling(x, phases, 8, FS / 2, FS)));
});
