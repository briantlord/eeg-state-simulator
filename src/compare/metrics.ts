import { welch } from '../analysis/psd.ts';
import { scalarValue } from '../core/registry.ts';
import type { Span } from '../mixer/artifacts/types.ts';
import { FS, type Signals } from '../mixer/model.ts';
import { bands, type Band, type Spectrum } from './types.ts';

const size = scalarValue('welch_nperseg');
const step = size - scalarValue('welch_noverlap');

/** Every comparison is on the original sample clock. A shared 0 means that
 * BOTH pipelines returned this sample. A 1 in either mask is sufficient to
 * reject it. Never glue the two sides of a gap together for spectral work. */
export function sharedTimes(maskA: Uint8Array, maskB: Uint8Array, events: Span[]) {
  if (maskA.length !== maskB.length) throw new Error('Both pipelines must cover the same samples.');
  const rejected = maskA.map((value, i) => value | maskB[i]!);
  const counts = new Uint32Array(rejected.length + 1);
  for (let i = 0; i < rejected.length; i++) counts[i + 1] = counts[i]! + rejected[i]!;
  const common = rejected.length - counts[rejected.length]!;
  const intact = (start: number, end: number) => counts[start] === counts[end];
  const windows: number[] = [];
  for (let i = 0; i + size <= rejected.length; i += step) {
    if (intact(i, i + size)) windows.push(i);
  }
  const usable = events.filter(({ start, end }) =>
    start >= 0 && end <= rejected.length && end > start && intact(start, end));
  return { common, rejected, windows, usable };
}

/** Hann periodograms on the common intact windows, averaged BEFORE taking
 * the peak. Power integrates all bin centers inside the selected registry band
 * (including endpoints). A flat zero spectrum has no peak frequency. */
export function spectrum(signal: Float64Array, windows: number[], band: Band = 'alpha'): Spectrum {
  if (!windows.length) return { peak: null, power: null };
  const df = FS / size;
  const sums = new Float64Array(size / 2 + 1);
  const first = Math.ceil(bands[band].lo / df), last = Math.floor(bands[band].hi / df);
  for (const start of windows) {
    const { power } = welch(signal.subarray(start, start + size), FS, size, 0);
    for (let i = first; i <= last; i++) sums[i] = sums[i]! + power[i]!;
  }
  let peak = first, sum = 0;
  for (let i = first; i <= last; i++) {
    sum += sums[i]!;
    if (sums[i]! > sums[peak]!) peak = i;
  }
  return { peak: sum ? peak * df : null, power: sum * df / windows.length };
}

/** A within-window morphology check, not an event detector. Compare absolute
 * peak times on the same electrode using the earliest tie. Each annotated
 * event contributes one observation, even if two events overlap. Exclude
 * undefined peak times when either waveform is zero throughout that span. */
export function eventRecovery(target: Float64Array, output: Float64Array, usable: Span[]) {
  let shift = 0, timed = 0, squared = 0, count = 0;
  for (const { start, end } of usable) {
    let x = start, y = start;
    for (let i = start; i < end; i++) {
      if (Math.abs(target[i]!) > Math.abs(target[x]!)) x = i;
      if (Math.abs(output[i]!) > Math.abs(output[y]!)) y = i;
      squared += (target[i]! - output[i]!) ** 2;
      count++;
    }
    if (target[x] && output[y]) {
      shift += Math.abs(x - y);
      timed++;
    }
  }
  return {
    timingMs: timed ? shift * 1000 / (FS * timed) : null, // @lit-ok sample delay to milliseconds
    eventError: count ? Math.sqrt(squared / count) : null,
  };
}

/** This input is the selected isolated source after gain, automation and
 * reference. Apply the pipeline fitted to the observed recording, not a
 * second fit on the isolated source. Muted/absent signals are unscorable. */
export function sourceDistortion(input: Signals | undefined, output: Signals | undefined, rejected: Uint8Array) {
  let change = 0, original = 0, count = 0;
  if (input && output) {
    for (const [c, before] of input.entries()) {
      const after = output[c]!;
      for (let i = 0; i < before.length; i++) {
        if (rejected[i]) continue;
        change += (before[i]! - after[i]!) ** 2;
        original += before[i]! ** 2;
        count++;
      }
    }
  }
  return {
    sourceChange: original ? Math.sqrt(change / count) : null,
    sourceRelative: original ? Math.sqrt(change / original) : null,
  };
}
