/**
 * Waveform shape, and the sign that must not be reasoned about.
 *
 * The rise-decay asymmetry sign is load-bearing: it determines the direction of the harmonic
 * structure a PAC estimator will see, the stored signal is standard polarity while the display
 * convention is negative-up, and a registry note already carried the formula inverted once.
 * So it is pinned here against the generated signal rather than against a comment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Rng } from '../src/core/rng/xoshiro128pp.ts';
import { applyWaveformShape, synthesizeDampedOscillator } from '../src/core/generators/oscillations.ts';
import { envelopeAndPhase } from '../src/core/dsp/fft.ts';
import { scalarValue } from '../src/core/registry.ts';

const FS = 256;
const N = 1 << 16; // 256 s
const F0 = 10;

/**
 * rdsym = rise / (rise + decay), segmented TROUGH TO TROUGH.
 *
 * Segmenting by rising zero crossings instead makes `rise` a quarter-cycle (zero to peak) and
 * `decay` a half-cycle (peak to trough), which forces a baseline of 1/3 regardless of the
 * waveform: a symmetric oscillator measured 0.316 that way. The bias then swamped the effect
 * being measured. Trough-to-trough is the bycycle definition and gives 0.5 for symmetric.
 */
function riseDecaySymmetry(x: Float64Array): number {
  const troughs: number[] = [];
  for (let i = 1; i < x.length - 1; i++) {
    if (x[i]! < x[i - 1]! && x[i]! <= x[i + 1]! && x[i]! < 0) troughs.push(i);
  }
  const vals: number[] = [];
  for (let c = 0; c + 1 < troughs.length; c++) {
    const a = troughs[c]!;
    const b = troughs[c + 1]!;
    if (b - a < 6) continue;
    let pk = a;
    for (let i = a; i < b; i++) if (x[i]! > x[pk]!) pk = i;
    const rise = pk - a;
    const decay = b - pk;
    if (rise > 0 && decay > 0) vals.push(rise / (rise + decay));
  }
  vals.sort((p, q) => p - q);
  return vals[Math.floor(vals.length / 2)]!;
}

function make(shape?: { triangularity: number; riseDecaySymmetry: number }) {
  return synthesizeDampedOscillator(
    Rng.substream(99, 'shape-test'),
    N,
    {
      f0: F0,
      bandwidthSharpHz: 1.0,
      rmsUv: 10,
      ...(shape ? { shape } : {}),
    },
    FS,
  );
}

test('an unshaped damped oscillator is symmetric', () => {
  const rd = riseDecaySymmetry(make());
  assert.ok(Math.abs(rd - 0.5) < 0.05, `rdsym ${rd}, expected ~0.5 for a linear oscillator`);
});

test('rdsym below 0.5 gives a steeper rise', () => {
  // A steeper rise is a shorter rise, so rdsym = rise/(rise+decay) goes DOWN.
  // The registry note once claimed the opposite. Measurement decides.
  const rd = riseDecaySymmetry(make({ triangularity: 0, riseDecaySymmetry: 0.35 }));
  assert.ok(rd < 0.45, `rdsym ${rd}, expected well below 0.5 for a steeper rise`);
});

test('rdsym above 0.5 reverses it', () => {
  const rd = riseDecaySymmetry(make({ triangularity: 0, riseDecaySymmetry: 0.65 }));
  assert.ok(rd > 0.55, `rdsym ${rd}, expected well above 0.5`);
});

test('the achieved rdsym tracks the requested one', () => {
  const a = riseDecaySymmetry(make({ triangularity: 0, riseDecaySymmetry: 0.45 }));
  const b = riseDecaySymmetry(make({ triangularity: 0, riseDecaySymmetry: 0.30 }));
  assert.ok(b < a, `rdsym did not decrease with asymmetry: ${a} then ${b}`);
});

test('shaping preserves the envelope, so bistable burst structure survives', () => {
  // Shape is applied to the phase; the envelope must be untouched.
  const plain = make();
  const shaped = make({ triangularity: 0.45, riseDecaySymmetry: 0.35 });
  const ep = envelopeAndPhase(plain.subarray(0, N));
  const es = envelopeAndPhase(shaped.subarray(0, N));

  let num = 0, dp = 0, ds = 0, mp = 0, ms = 0;
  const n = N;
  for (let i = 0; i < n; i++) { mp += ep.envelope[i]!; ms += es.envelope[i]!; }
  mp /= n; ms /= n;
  for (let i = 0; i < n; i++) {
    const a = ep.envelope[i]! - mp;
    const b = es.envelope[i]! - ms;
    num += a * b; dp += a * a; ds += b * b;
  }
  const r = num / Math.sqrt(dp * ds);
  assert.ok(r > 0.9, `envelope correlation ${r.toFixed(3)} — shaping disturbed the envelope`);
});

test('triangularity sharpens extrema without breaking peak/trough symmetry', () => {
  // A triangle is symmetric between peak and trough; it sharpens BOTH. Peak-trough asymmetry
  // would have to come from somewhere else, and this asserts triangularity is not it.
  const x = make({ triangularity: 0.9, riseDecaySymmetry: 0.5 });
  let pos = 0;
  for (let i = 0; i < N; i++) if (x[i]! > 0) pos++;
  const frac = pos / N;
  assert.ok(Math.abs(frac - 0.5) < 0.03, `fraction above zero ${frac}, expected ~0.5`);
});

function meanSquare(x: Float64Array): number {
  return x.reduce((sum, v) => sum + v * v, 0) / x.length;
}

function harmonicPower(x: Float64Array, hz: number): number {
  let re = 0, im = 0;
  for (let i = 0; i < x.length; i++) {
    const phase = 2 * Math.PI * hz * i / FS;
    re += x[i]! * Math.cos(phase);
    im += x[i]! * Math.sin(phase);
  }
  return 2 * (re * re + im * im) / (x.length * x.length);
}

test('alpha retains cycle shape, power and harmonics across the former radix-2 cutoff', () => {
  const shape = {
    triangularity: scalarValue('alpha_shape_triangularity'),
    riseDecaySymmetry: scalarValue('alpha_shape_rdsym'),
  };
  const h2 = (v: Float64Array) => harmonicPower(v, 2 * F0) / harmonicPower(v, F0);
  // The stationary tone isolates the processing step from stochastic bursting. Matching
  // five-second windows on either side contain the same integer number of cycles.
  for (const seconds of [30, 90, 120, 300, 600]) {
    const n = seconds * FS;
    const cut = 2 ** Math.floor(Math.log2(n));
    for (let seed = 1000; seed <= 1005; seed++) {
      const phase = Rng.substream(seed, 'shape').uniform(-Math.PI, Math.PI);
      const x = Float64Array.from({ length: n }, (_, i) => Math.sin(2 * Math.PI * F0 * i / FS + phase));
      applyWaveformShape(x, shape);
      const before = x.subarray(cut - FS * 5, cut);
      const after = x.subarray(cut, cut + FS * 5);
      const label = `${seconds} s, seed ${seed}`;
      assert.ok(Math.abs(1 - meanSquare(before) / meanSquare(after)) < 0.001, label);
      assert.ok(h2(after) > 0.001 && Math.abs(1 - h2(before) / h2(after)) < 0.001, label);
      for (const block of [before, after]) {
        // The sampled peak is quantized to within a sample of the requested cycle position.
        assert.ok(Math.abs(riseDecaySymmetry(block) - shape.riseDecaySymmetry) < F0 / FS, label);
      }
    }
  }
});

test('reflected analytic extension agrees with a known triangle at both ends', () => {
  // Include the last cosine peak so both reflections continue the known periodic waveform.
  const x = Float64Array.from({ length: FS * 30 + 1 }, (_, i) => Math.cos(2 * Math.PI * F0 * i / FS));
  const expected = x.map(v => 2 / Math.PI * Math.asin(v));
  applyWaveformShape(x, { triangularity: 1, riseDecaySymmetry: 0.5 });
  const maxError = x.reduce((worst, v, i) => Math.max(worst, Math.abs(v - expected[i]!)), 0);
  assert.ok(maxError < 0.0001, `largest error ${maxError}`);
});

test('non-power-of-two damped oscillators replay deterministically at the requested RMS', () => {
  const draw = () => synthesizeDampedOscillator(Rng.substream(119, 'alpha'), 90 * FS, {
    f0: F0, bandwidthSharpHz: 1, rmsUv: 10,
    shape: { triangularity: 0.45, riseDecaySymmetry: 0.35 },
  }, FS);
  const x = draw();
  assert.deepEqual(draw(), x);
  assert.ok(Math.abs(Math.sqrt(meanSquare(x.subarray(0, FS * 30))) - 10) < 1e-10);
  assert.ok(riseDecaySymmetry(x.subarray(64 * FS)) < 0.45);
});
