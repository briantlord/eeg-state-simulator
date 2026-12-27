/** Source edits are local to their patch and precede the recording reference. */
import { filtfilt, lowpass } from '../core/dsp/biquad.ts';
import { analyticSignal } from '../core/dsp/fft.ts';
import { normalizeRms } from '../core/generators/aperiodic.ts';
import { DEFAULT_ENVELOPE_DEPTH, DEFAULT_ENVELOPE_RATE_HZ,
  synthesizeOscillation } from '../core/generators/oscillations.ts';
import { ALL_POSITIONS, CHANNEL_POSITIONS, modesOf, projectInto } from '../core/generators/projection.ts';
import { bandEdges, provisionalValue, scalarValue, uncertainty, type StateId } from '../core/registry.ts';
import { Rng } from '../core/rng/xoshiro128pp.ts';
import { renderNativeRhythm } from './baseline.ts';
import { blank, FS, N, type Params, type Signals } from './model.ts';

const front = Math.max(...CHANNEL_POSITIONS.map(c => c.y));
const back = Math.min(...CHANNEL_POSITIONS.map(c => c.y));
const ap = ALL_POSITIONS.map(c => (c.y - back) / (front - back));

function energy(signals: Signals): number {
  let total = 0;
  for (const row of signals) for (let i = 0; i < row.length; i++) total += row[i]! ** 2;
  return total;
}

/** Keep a shape edit distinct from the source's amplitude fader. */
function matchEnergy(edited: Signals, original: Signals): Signals {
  const scale = Math.sqrt(energy(original) / (energy(edited) || 1));
  for (const row of edited) for (let i = 0; i < row.length; i++) row[i] = row[i]! * scale;
  return edited;
}

/** Expand existing bursts using the joint RMS over a centered carrier cycle. */
function bursts(input: Signals, hz: number, amount: number): Signals {
  const n = input[0]!.length;
  const cumulative = new Float64Array(n + 1);
  for (const row of input) {
    for (let i = 0; i < n; i++) cumulative[i + 1] = cumulative[i + 1]! + row[i]! ** 2;
  }
  for (let i = 0; i < n; i++) cumulative[i + 1] = cumulative[i + 1]! + cumulative[i]!;
  const average = cumulative[n]! / n || 1;
  const radius = Math.round(FS / (2 * hz));
  const gains = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n, i + radius);
    const rms = Math.sqrt((cumulative[hi]! - cumulative[lo]!) / (hi - lo) / average);
    gains[i] = 1 + amount * (rms - 1);
  }
  return matchEnergy(input.map(row => row.map((x, i) => x * gains[i]!)), input);
}

/** Positive delays run front to back. Reflect the leading edge instead of wrapping the record. */
function propagate(input: Signals, ms: number): Signals {
  const samples = Math.abs(ms) * FS / 1000; // @lit-ok ms to seconds
  return input.map((row, c) => {
    const delay = samples * (ms > 0 ? 1 - ap[c]! : ap[c]!);
    const whole = Math.floor(delay);
    const fraction = delay - whole;
    return row.map((_, i) => (1 - fraction) * row[Math.abs(i - whole)]! +
      fraction * row[Math.abs(i - whole - 1)]!);
  });
}

export function rhythm(
  id: 'alpha' | 'beta' | 'theta' | 'delta', seed: number, native: Signals, p: Params,
  state: StateId, depth?: number,
): Signals {
  const band = bandEdges(`${id}_band`);
  const alpha = id === 'alpha';
  const center = alpha ? scalarValue('alpha_peak') : (band.lo + band.hi) / 2;
  const width = alpha ? provisionalValue('alpha_bandwidth_sharp') : band.hi - band.lo;
  const hz = p.hz!;
  // Narrow low delta symmetrically when a full-width passband would cross the low edge.
  const bandwidth = alpha ? p.bandwidth! : id === 'delta' ? Math.min(width, 2 * (hz - band.lo)) : width;
  const original = hz === center && bandwidth === width && native.some(row => row.some(Boolean));
  const input = original ? native : renderNativeRhythm(id, seed, state, hz, bandwidth, depth, native[0]!.length);
  if (alpha && p.burst) return bursts(input, hz, p.burst / 100);
  if (id === 'delta' && p.delay) return propagate(input, p.delay);
  if ((id === 'beta' || id === 'theta') && p.focus) {
    const focus = p.focus / 100;
    return matchEnergy(input.map((row, c) => {
      const scale = 1 + focus * (2 * ap[c]! - 1);
      return row.map(x => x * scale);
    }), input);
  }
  return input;
}

/**
 * Two matching sets of spatial modes. Strength is the amplitude coefficient of
 * the shared component. Synchrony controls smooth phase jitter within that
 * component. Positive lag rotates its analytic phase backwards, at every Hz.
 * These are injection settings, not estimated electrode connectivity.
 */
export function connectivity(seed: number, p: Params, n = N): Signals {
  const out = blank(n);
  const { lo, hi } = bandEdges('alpha_band');
  const halfWidth = (hi - lo) / 2;
  const amp = uncertainty('coupling_amp');
  const rmsUv = (amp.lo + amp.hi) / (2 * scalarValue('amp_pp_to_rms'));
  const carrier = (name: string) => synthesizeOscillation(Rng.substream(seed, name), n, {
    bandLo: p.hz! - halfWidth, bandHi: p.hz! + halfWidth, rmsUv,
    envelopeDepth: DEFAULT_ENVELOPE_DEPTH, envelopeRateHz: DEFAULT_ENVELOPE_RATE_HZ,
  }, FS);
  const drivers = modesOf('coupling_src').map(mode => {
    const signal = carrier('mixer/' + mode);
    projectInto(out, signal, mode);
    return signal;
  });
  const lag = p.lag! * Math.PI / 180; // @lit-ok degrees to radians
  const c = p.strength! / 100;
  const independent = Math.sqrt(1 - c * c);
  // For Gaussian jitter the mean phase vector has length exp(-variance/2).
  // Bound the zero setting at the inverse sample count to keep variance finite.
  const sigma = Math.sqrt(-2 * Math.log(Math.max(1 / n, p.sync! / 100)));
  for (const [k, mode] of modesOf('coupling_dst').entries()) {
    const target = carrier('mixer/' + mode);
    if (c > 0) {
      const driver = drivers[k % drivers.length]!;
      const padded = new Float64Array(2 ** Math.ceil(Math.log2(n)));
      padded.set(driver);
      const { im } = analyticSignal(padded);
      const rng = Rng.substream(seed, 'mixer/jitter/' + mode);
      const jitter = Float64Array.from({ length: n }, () => rng.normal());
      filtfilt(jitter, [lowpass(DEFAULT_ENVELOPE_RATE_HZ, FS, Math.SQRT1_2)]);
      const mean = jitter.reduce((a, b) => a + b, 0) / n;
      for (let i = 0; i < n; i++) jitter[i] = jitter[i]! - mean;
      normalizeRms(jitter, sigma, n);
      for (let i = 0; i < n; i++) {
        const angle = lag + jitter[i]!;
        const shared = driver[i]! * Math.cos(angle) + im[i]! * Math.sin(angle);
        target[i] = c * shared + independent * target[i]!;
      }
      normalizeRms(target, rmsUv, n);
    }
    projectInto(out, target, mode);
  }
  return out;
}
