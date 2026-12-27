/** Fixed-epoch processing. All channels see the same linear operator before
 * any samples are rejected, including the matched ground-truth components. */
import type { Biquad } from '../core/dsp/biquad.ts';
import { chainSections, FilterPass } from '../core/filters/hpf.ts';
import { enumValue, scalarValue } from '../core/registry.ts';
import { FS, type Signals } from '../mixer/model.ts';

export interface Filters {
  highpass: number;
  lowpass: number;
  notch: number;
}

/** Zero bypasses that section. These are experiment choices in Hz. */
export const HIGH_PASS: readonly number[] = [0, 0.5, 1, 2, 5]; // @lit-ok high-pass menu
export const LOW_PASS: readonly number[] = [0, 15, 30, 40, 70, 100]; // @lit-ok low-pass menu
export const NOTCH: readonly number[] = [0, ...enumValue('line_freq').map(Number)];
const NOTCH_Q = 30; // @lit-ok fixed lab notch design, per-pass quality factor

function checkSamples(input: Signals): number {
  const n = input[0]?.length;
  if (!n) throw new RangeError('Processing requires nonempty EEG channels.');
  for (const row of input) {
    if (!(row instanceof Float64Array) || row.length !== n || !row.every(Number.isFinite)) {
      throw new RangeError('Processing requires finite, aligned EEG channels.');
    }
  }
  return n;
}

function sectionsFor({ highpass, lowpass, notch }: Filters): Biquad[] {
  if (!HIGH_PASS.includes(highpass) || !LOW_PASS.includes(lowpass) || !NOTCH.includes(notch)) {
    throw new RangeError('Unsupported processing frequency.');
  }
  const sections = chainSections({
    highpassHz: highpass || null, lowpassHz: lowpass || null,
    type: 'zeroPhase', order: scalarValue('filter_order'),
  }, FS);
  if (notch) {
    // Zeros at ±w. Prewarp the one-pass half-power bandwidth f0/Q.
    const width = Math.tan(Math.PI * notch / (FS * NOTCH_Q));
    const b0 = 1 / (1 + width);
    const b1 = -2 * b0 * Math.cos(2 * Math.PI * notch / FS);
    sections.push({ b0, b1, b2: b0, a1: b1, a2: (1 - width) * b0 });
  }
  return sections;
}

/** Zero-phase, noncausal. The reverse pass squares the magnitude response.
 * Odd reflections preserve the endpoint slopes. They are synthetic context
 * and cannot guarantee the true signal outside this finite recording. */
export function filterSignals(input: Signals, settings: Filters): Signals {
  const n = checkSamples(input);
  const sections = sectionsFor(settings);
  if (!sections.length) return input.map(row => row.slice());
  if (n < 2) throw new RangeError('Filtering requires at least two samples.');
  // All supported sections have conjugate poles. Give even the slowest
  // pole time to decay before the crop, up to one full reflection per edge.
  const radius = Math.max(...sections.map(s => Math.sqrt(s.a2)));
  const decay = 1e-8; // @lit-ok numerical startup transient tolerance
  const pad = Math.min(n - 1, Math.ceil(Math.log(decay) / Math.log(radius)));
  return input.map(row => {
    const padded = new Float64Array(n + 2 * pad);
    padded.set(row, pad);
    for (let i = 1; i <= pad; i++) {
      padded[pad - i] = 2 * row[0]! - row[i]!;
      padded[pad + n - 1 + i] = 2 * row[n - 1]! - row[n - 1 - i]!;
    }
    const forward = new FilterPass(sections).push(padded);
    const result = new FilterPass(sections).push(forward.reverse()).reverse().slice(pad, pad + n);
    if (!result.every(Number.isFinite)) throw new RangeError('Nonfinite filtered EEG.');
    return result;
  });
}

/** One all-channel time mask, 1 = rejected. Retain the data and its original
 * indices. Never concatenate through a gap or turn missing EEG into zeros. */
export function rejectionMask(filtered: Signals, threshold: number, padMs: number): Uint8Array {
  const limit = 500; // @lit-ok shared upper slider endpoint in µV or ms
  if (![threshold, padMs].every(x => Number.isFinite(x) && x >= 0 && x <= limit)) {
    throw new RangeError('Unsupported rejection threshold or padding.');
  }
  const n = checkSamples(filtered);
  const mask = new Uint8Array(n);
  if (threshold === 0) return mask;
  const pad = Math.round(padMs * FS / 1000); // @lit-ok milliseconds to samples
  let filledUntil = 0;
  for (let i = 0; i < n; i++) {
    for (const row of filtered) {
      if (Math.abs(row[i]!) <= threshold) continue;
      const end = Math.min(n, i + pad + 1);
      mask.fill(1, Math.max(filledUntil, i - pad), end);
      filledUntil = end;
      break;
    }
  }
  return mask;
}
