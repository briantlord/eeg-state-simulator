import { Rng } from '../../core/rng/xoshiro128pp.ts';
import { N, SECONDS, type Signals } from '../model.ts';

export interface Span { start: number; end: number }
export interface ArtifactTrack {
  signals: Signals;
  /** Half-open intervals in sample units. ECG uses one-sample R markers. */
  spans: Span[];
}

/** One event per jittered slot. Reserve the largest supported event so shape
 * and level changes keep all onsets fixed. Different tracks can overlap. */
export function schedule(seed: number, id: string, rate: number, length: number): number[] {
  const count = rate * SECONDS / 60; // @lit-ok seconds per minute
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(length) ||
      length < 1 || length * count > N) throw new RangeError('Events do not fit this epoch.');
  const rng = Rng.substream(seed, 'mixer/artifacts/slots/' + id);
  return Array.from({ length: count }, (_, i) => {
    const left = Math.floor(i * N / count);
    const last = Math.floor((i + 1) * N / count) - length;
    return left + Math.floor(rng.nextFloat() * (last + 1 - left));
  });
}
