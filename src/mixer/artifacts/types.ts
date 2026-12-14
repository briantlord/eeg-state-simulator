import { Rng } from '../../core/rng/xoshiro128pp.ts';
import { FS, N, type Signals } from '../model.ts';

export interface Span { start: number; end: number }
export interface ArtifactTrack {
  signals: Signals;
  /** Half-open intervals in sample units. ECG uses one-sample R markers. */
  spans: Span[];
}

/** A scheduled train and a manually placed set of events use the same
 * generators. Only their actual sample intervals differ. */
export function eventSpans(
  seed: number, id: string, rate: number, reserve: number, length: number, n: number,
  clips?: readonly Span[],
): Span[] {
  return clips?.length
    ? clips.map(({ start, end }) => ({ start, end }))
    : schedule(seed, id, rate, reserve, n).map(start => ({ start, end: start + length }));
}

/** One event per jittered slot. Reserve the largest supported event so shape
 * and level changes keep all onsets fixed. Different tracks can overlap. */
export function schedule(seed: number, id: string, rate: number, length: number, n = N): number[] {
  const count = rate * (n / FS) / 60; // @lit-ok seconds per minute
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(length) ||
      length < 1 || length * count > n) throw new RangeError('Events do not fit this epoch.');
  const rng = Rng.substream(seed, 'mixer/artifacts/slots/' + id);
  return Array.from({ length: count }, (_, i) => {
    const left = Math.floor(i * n / count);
    const last = Math.floor((i + 1) * n / count) - length;
    return left + Math.floor(rng.nextFloat() * (last + 1 - left));
  });
}
