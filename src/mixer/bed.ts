/** Edits operate on the separated field before referencing. The release stays immutable. */
import { fft } from '../core/dsp/fft.ts';
import { modesOf, projectInto } from '../core/generators/projection.ts';
import { provisionalValue, type StateId } from '../core/registry.ts';
import { Rng } from '../core/rng/xoshiro128pp.ts';
import { backgroundDefaults, FS, blank, type Signals, type Params } from './model.ts';

function energy(signals: Signals): number {
  let sum = 0;
  for (const row of signals) for (const v of row) sum += v * v;
  return sum;
}

/** One global calibration preserves the spatial pattern, including weak channels. */
function matchLevel(out: Signals, native: Signals, gain = 1): Signals {
  const power = energy(out);
  const scale = power > Number.EPSILON ? gain * Math.sqrt(energy(native) / power) : 0;
  for (const row of out) for (let i = 0; i < row.length; i++) row[i] = row[i]! * scale;
  return out;
}

/**
 * The released background has already been projected and respiration-modulated.
 * Model the change in its spectrum with a target/reference power ratio. In N3
 * both populations share the exponent, the slider moves only the slow knee,
 * and each population retains its own integrated share of the nominal power.
 */
function spectrum(state: StateId, p: Params, n: number): Float64Array {
  const bins = new Float64Array(n / 2 + 1);
  const fast = state === 'n3' ? provisionalValue('background_fast_fraction_n3') : 0;
  function add(hz: number, share: number) {
    const k = hz ** p.exponent!;
    const component = new Float64Array(bins.length);
    let sum = 0;
    // Start at the first resolved frequency. This also defines the zero-knee limit.
    for (let i = 1; i < bins.length; i++) {
      component[i] = 1 / (k + (i * FS / n) ** p.exponent!);
      sum += component[i]!;
    }
    for (let i = 1; i < bins.length; i++) bins[i] = bins[i]! + share * component[i]! / sum;
  }
  add(p.knee!, 1 - fast);
  if (fast) add(provisionalValue('background_fast_knee_n3'), fast);
  bins[0] = 1; // No frequency-dependent gain at DC.
  return bins;
}

/**
 * Bluestein's DFT via the existing radix-two FFT. The epoch length is not a
 * power of two. Padding the EEG itself would change its bin frequencies and
 * transfer power across bins on cropping. Only the chirp convolution is padded.
 * One transform plan and workspace serve every channel of a render.
 */
function epochTransform(n: number) {
  const size = 2 ** Math.ceil(Math.log2(2 * n - 1));
  const c = new Float64Array(size), s = new Float64Array(size);
  const kr = new Float64Array(size), ki = new Float64Array(size);
  for (let i = 0; i < n; i++) {
    const phase = Math.PI * (i * i % (2 * n)) / n;
    c[i] = kr[i] = Math.cos(phase);
    s[i] = ki[i] = Math.sin(phase);
    if (i) {
      kr[size - i] = kr[i]!;
      ki[size - i] = ki[i]!;
    }
  }
  fft(kr, ki);
  const a = new Float64Array(size), b = new Float64Array(size);
  return (re: Float64Array, im: Float64Array) => {
    a.fill(0, n);
    b.fill(0, n);
    for (let i = 0; i < n; i++) {
      a[i] = re[i]! * c[i]! + im[i]! * s[i]!;
      b[i] = im[i]! * c[i]! - re[i]! * s[i]!;
    }
    fft(a, b);
    for (let i = 0; i < size; i++) {
      const real = a[i]! * kr[i]! - b[i]! * ki[i]!;
      b[i] = b[i]! * kr[i]! + a[i]! * ki[i]!;
      a[i] = real;
    }
    fft(a, b, true);
    for (let i = 0; i < n; i++) {
      re[i] = a[i]! * c[i]! + b[i]! * s[i]!;
      im[i] = b[i]! * c[i]! - a[i]! * s[i]!;
    }
  };
}

export function background(native: Signals, state: StateId, p: Params): Signals {
  const base = backgroundDefaults(state);
  const gain = 10 ** (p.offset! / 20); // @lit-ok dB to voltage ratio
  if (base.knee === p.knee && base.exponent === p.exponent) {
    return gain === 1 ? native : native.map(row => row.map(v => v * gain));
  }
  const n = native[0]!.length;
  const original = spectrum(state, base, n);
  const weights = spectrum(state, p, n).map((power, i) => Math.sqrt(power / original[i]!));
  const transform = epochTransform(n);
  const out = native.map(row => row.slice());
  // Apply the same real, even gain to every lead. Packing pairs of real
  // channels into a complex row halves the transforms without mixing leads.
  for (let ch = 0; ch < out.length; ch += 2) {
    const re = out[ch]!, im = out[ch + 1] ?? new Float64Array(n);
    transform(re, im);
    for (let i = 0; i < n; i++) {
      const g = weights[Math.min(i, n - i)]! / n;
      re[i] = re[i]! * g;
      im[i] = -im[i]! * g;
    }
    transform(re, im); // Conjugate before and after for the inverse transform.
    for (let i = 0; i < n; i++) im[i] = -im[i]!;
  }
  // Bound the aggregate RMS even for a steep, knee-free tilt. Only the
  // explicit dB offset changes the overall level.
  return matchLevel(out, native, gain);
}

/** A tone replaces only the additive voltage. The depth fader controls the
 * broadband carrier modulation separately in the native generator. */
export function infra(native: Signals, seed: number, p: Params, state: StateId): Signals {
  if (p.hz === 0) return native;
  const families = state === 'n1' || state === 'n2' || state === 'n3'
    ? ['isf_frontomedial'] as const
    : ['isf_frontomedial', 'isf_sensorimotor', 'isf_posterior'] as const;
  const n = native[0]!.length;
  const out = blank(n);
  const step = 2 * Math.PI * p.hz! / FS;
  for (const family of families) for (const mode of modesOf(family)) {
    const phase = Rng.substream(seed, `mixer/infra/${mode}`).uniform(0, 2 * Math.PI);
    const signal = new Float64Array(n);
    for (let i = 0; i < n; i++) signal[i] = Math.sin(phase + i * step);
    projectInto(out, signal, mode);
  }
  return matchLevel(out, native);
}
