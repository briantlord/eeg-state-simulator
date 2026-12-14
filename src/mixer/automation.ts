/** Sample-aligned source control in raw electrode space, before reference.
 * Placed events are synthesized at the requested length by their generators.
 * This layer applies time-varying gains and instantaneous frequency offsets. */
import { analyticSignal } from '../core/dsp/fft.ts';
import { FS, type Clip, type Recipe, type Signals, type SourceId } from './model.ts';
import type { ArtifactTrack, Span } from './artifacts/types.ts';

export function lane(recipe: Recipe, track: SourceId): Clip[] {
  return recipe.timeline?.clips.filter(c => c.track === track).sort((a, b) => a.start - b.start) ?? [];
}

export function includes(clips: readonly Clip[], sample: number) {
  return clips.some(({ start, end }) => start <= sample && sample < end);
}

/** The same phase rotation is applied to every lead of this source. For a
 * linearly changing centre, integrate the shift in Hz over elapsed seconds.
 * This translates the analytic spectrum, keeping the existing modulation.
 * A gap restarts the shift at zero. Adjacent clips share a phase boundary. */
function rotations(clips: readonly Clip[], center: number, n: number) {
  if (!clips.some(c => c.hzFrom !== undefined && (c.hzFrom !== center || c.hzTo !== center))) return;
  const cos = new Float64Array(n), sin = new Float64Array(n);
  let phase = 0, last = 0;
  for (const c of clips) {
    if (last !== c.start) phase = 0;
    const startHz = c.hzFrom ?? center, stopHz = c.hzTo ?? center;
    const slope = (stopHz - startHz) / (c.end - c.start - 1);
    for (let i = c.start; i < c.end; i++) {
      cos[i] = Math.cos(phase);
      sin[i] = Math.sin(phase);
      const delta = startHz - center + slope * (i - c.start + (i === c.end - 1 ? 0 : 0.5));
      phase += 2 * Math.PI * delta / FS;
    }
    last = c.end;
  }
  return { cos, sin };
}

export function automate(input: Signals, clips: readonly Clip[], center = 0): Signals {
  if (!clips.length) return input;
  const n = input[0]!.length;
  const gain = new Float64Array(n);
  for (const c of clips) {
    const last = c.end - 1;
    for (let i = c.start; i <= last; i++) {
      const f = (i - c.start) / (last - c.start);
      const distance = Math.min(i - c.start, last - i);
      const taper = distance >= c.fade ? 1 : (1 - Math.cos(Math.PI * distance / c.fade)) / 2;
      gain[i] = (c.from + f * (c.to - c.from)) * taper;
    }
  }
  const rotation = rotations(clips, center, n);
  const padded = rotation && new Float64Array(2 ** Math.ceil(Math.log2(n)));
  return input.map(row => {
    let q: Float64Array | undefined;
    if (padded) {
      padded.set(row);
      q = analyticSignal(padded).im;
    }
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      if (!gain[i]) continue;
      const sample = rotation && q
        ? row[i]! * rotation.cos[i]! - q[i]! * rotation.sin[i]!
        : row[i]!;
      out[i] = sample * gain[i]!;
    }
    return out;
  });
}

export function spansFor(clips: readonly Clip[]): Span[] {
  return clips.map(({ start, end }) => ({ start, end }));
}

/** Continuous noise gets coverage intervals. ECG markers are kept separate
 * from coverage and follow the reference recording's actual heartbeats. */
export function automateArtifact(raw: ArtifactTrack, clips: Clip[]): ArtifactTrack {
  if (!clips.length) return raw;
  const spans = clips[0]!.track === 'ecg'
    ? raw.spans.filter(({ start }) => includes(clips, start))
    : spansFor(clips);
  return { signals: automate(raw.signals, clips), spans };
}
