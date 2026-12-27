import { ALL_POSITIONS } from '../../core/generators/projection.ts';
import { Rng } from '../../core/rng/xoshiro128pp.ts';
import { blank, FS, N, type Params } from '../model.ts';
import { eventSpans, type ArtifactTrack, type Span } from './types.ts';

/** Two illustrative fields anchored to the montage. Add the frontopolar
 * lobes for lid closure, or subtract the lateral lobes for horizontal gaze.
 * "uv" is the absolute peak at the strongest electrode before referencing. */
function field(left: string, right: string, sign: number) {
  const lobe = (label: string) => {
    const center = ALL_POSITIONS.find(c => c.label === label)!;
    const spread = 0.4; // @lit-ok illustrative footprint in unit scalp coordinates
    return ALL_POSITIONS.map(c =>
      1 / (spread ** 2 + (c.x - center.x) ** 2 + (c.y - center.y) ** 2));
  };
  const a = lobe(left), b = lobe(right);
  const weights = b.map((x, i) => x + sign * a[i]!);
  const peak = Math.max(...weights.map(Math.abs));
  return weights.map(w => w / peak);
}

const blink = field('Fp1', 'Fp2', 1);
const horizontal = field('F7', 'F8', -1);
const samples = (ms: number) => Math.round(ms * FS / 1000); // @lit-ok ms to samples
const edge = samples(40); // @lit-ok illustrative transition time in ms
const ramp = (x: number) => (1 - Math.cos(Math.PI * x)) / 2;

export function ocular(id: 'blink' | 'saccade', seed: number, p: Params, n = N, clips?: readonly Span[]): ArtifactTrack {
  const lid = id === 'blink';
  const weights = lid ? blink : horizontal;
  const duration = lid ? samples(p.width!) : samples(p.hold!) + 2 * edge;
  // Reserve the widest allowed waveform so duration edits never move an onset.
  const reserve = lid ? samples(600) : samples(1200) + 2 * edge; // @lit-ok dial maxima in ms
  const spans = eventSpans(seed, id, p.rate!, reserve, duration, n, clips);
  const rng = Rng.substream(seed, 'mixer/ocular/' + id);
  const signals = blank(n);
  let direction = lid ? 1 : p.direction || (rng.nextFloat() < 0.5 ? -1 : 1);
  for (const { start, end } of spans) {
    const length = end - start;
    const rise = lid
      ? Math.round(length * rng.uniform(0.23, 0.33)) // @lit-ok illustrative blink rise fraction
      : edge;
    const fall = lid ? length - rise : edge;
    for (let i = 0; i < length; i++) {
      // First and last nonzero samples lie inside [start, end).
      const shape = i < rise ? ramp((i + 1) / (lid ? rise : rise + 1))
        : i >= length - fall ? ramp((length - i) / (fall + 1)) : 1;
      const value = direction * p.uv! * shape;
      for (const [c, row] of signals.entries()) row[start + i] = row[start + i]! + value * weights[c]!;
    }
    if (!lid && p.direction === 0) direction *= -1;
  }
  return { signals, spans };
}
