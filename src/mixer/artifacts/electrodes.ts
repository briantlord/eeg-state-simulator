import { normalizeRms } from '../../core/generators/aperiodic.ts';
import { Rng } from '../../core/rng/xoshiro128pp.ts';
import { blank, FS, N, type Params } from '../model.ts';
import { eventSpans, type ArtifactTrack, type Span } from './types.ts';

const samples = (ms: number) => ms * FS / 1000; // @lit-ok milliseconds to samples
const tail = 3; // @lit-ok display support in exponential time constants

/** Seeded slow wander. Periodic phase warping keeps the mean cycle rate
 * fixed over the epoch. Center before scaling, including for partial cycles. */
function drift(row: Float64Array, seed: number, p: Params) {
  const n = row.length;
  const rng = Rng.substream(seed, 'mixer/electrode/drift');
  const phase = rng.uniform(0, 2 * Math.PI);
  const warp = rng.uniform(0, 2 * Math.PI);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    const wobble = 0.25 * Math.sin(2 * Math.PI * i / n + warp); // @lit-ok illustrative phase excursion in radians
    row[i] = Math.sin(2 * Math.PI * p.hz! * i / FS + phase + wobble);
    mean += row[i]!;
  }
  mean /= n;
  for (let i = 0; i < n; i++) row[i] = row[i]! - mean;
  normalizeRms(row, p.uv!, n);
}

/** Abrupt signed step followed by exponential recovery. Soften only the last
 * time constant to avoid a second step at the end of the marked interval. */
function pop(burst: Float64Array, rng: Rng, p: Params, decay: number) {
  const peak = rng.nextFloat() < 0.5 ? -p.uv! : p.uv!;
  for (let i = 0; i < burst.length; i++) {
    const t = i / decay;
    const fade = t <= tail - 1 ? 1 : (1 - Math.cos(Math.PI * (tail - t))) / 2;
    burst[i] = peak * Math.exp(-t) * fade;
  }
}

/** Poor contact adds broadband noise and a rough baseline step. Start the
 * correlated component at its stationary variance to include onset jumps. */
function contact(burst: Float64Array, rng: Rng, p: Params) {
  const memory = Math.exp(-1 / samples(100)); // @lit-ok illustrative baseline memory in ms
  const innovation = Math.sqrt(1 - memory * memory);
  let level = rng.normal();
  for (let i = 0; i < burst.length; i++) {
    level = memory * level + innovation * rng.normal();
    burst[i] = level + rng.normal();
  }
  normalizeRms(burst, p.uv!, burst.length);
}

/** Apply to one raw electrode, before referencing. Moving the electrode
 * preserves the entire waveform, even when choosing a mastoid. */
export function electrode(id: 'pop' | 'drift' | 'contact', seed: number, p: Params,
  n = N, clips?: readonly Span[]): ArtifactTrack {
  const signals = blank(n);
  const row = signals[p.lead!];
  if (!row) throw new RangeError('Unknown artifact electrode.');
  if (id === 'drift') {
    drift(row, seed, p);
    return { signals, spans: [] };
  }
  const length = Math.round(samples(id === 'pop' ? tail * p.decay! : p.duration!));
  // Reserve the maximum dial width to keep the same onsets after duration edits.
  const reserve = samples(id === 'pop' ? tail * 1500 : 3000); // @lit-ok dial maxima in ms
  const spans = eventSpans(seed, id, p.rate!, reserve, length, n, clips);
  for (const [index, { start, end }] of spans.entries()) {
    const rng = Rng.substream(seed, `mixer/electrode/${id}/${index}`);
    const burst = row.subarray(start, end);
    if (id === 'pop') pop(burst, rng, p, clips?.length ? burst.length / tail : samples(p.decay!));
    else contact(burst, rng, p);
  }
  return { signals, spans };
}
