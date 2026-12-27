/** Illustrative observation-layer fields, projected before the recording reference. */
import { bandpassSections, filtfilt } from '../../core/dsp/biquad.ts';
import { normalizeRms } from '../../core/generators/aperiodic.ts';
import { ALL_POSITIONS } from '../../core/generators/projection.ts';
import { boundValue } from '../../core/registry.ts';
import { Rng } from '../../core/rng/xoshiro128pp.ts';
import { blank, FS, N, type Params } from '../model.ts';
import { eventSpans, type ArtifactTrack, type Span } from './types.ts';

const samples = (ms: number) => Math.round(ms * FS / 1000); // @lit-ok milliseconds per second
const reserve = 2 * FS; // Longest burst on the duration dial, in samples.
const band = bandpassSections(boundValue('emg_band').v, FS * 3 / 8, FS, 4); // @lit-ok DSP guard below Nyquist and filter order

function carrier(seed: number, stream: string, length: number) {
  const rng = Rng.substream(seed, stream);
  const noise = Float64Array.from({ length: Math.max(reserve, length) }, () => rng.normal());
  filtfilt(noise, band);
  const burst = noise.subarray(0, length);
  for (let i = 0; i < length; i++) {
    burst[i] = burst[i]! * (1 - Math.cos(2 * Math.PI * i / (length - 1))) / 2;
  }
  return normalizeRms(burst, 1, length);
}

/** Two shared carriers per temple. Rotate their mixture smoothly front to
 * back, so neighboring sites are coherent without duplicating every trace.
 * The dominant temple has the requested RMS over each tapered burst. */
export function emg(seed: number, p: Params, n = N, clips?: readonly Span[]): ArtifactTrack {
  const signals = blank(n);
  const spans = eventSpans(seed, 'emg', p.rate!, reserve, samples(p.duration!), n, clips);
  for (const side of [-1, 1]) {
    const gain = p.uv! * Math.min(1, 1 + side * p.side! / 100); // @lit-ok signed percentage
    if (!gain) continue;
    const weights = ALL_POSITIONS.map(({ x, y }) => {
      const distance2 = (x - side) ** 2 + y ** 2;
      const local = (1 + side * Math.max(-1, Math.min(1, x))) / 2;
      const scale = gain * local * Math.exp(-2 * distance2);
      return [scale * Math.cos(y), scale * Math.sin(y)] as const;
    });
    for (const [ordinal, { start, end }] of spans.entries()) {
      const length = end - start;
      const key = `mixer/artifacts/emg/${side}/${ordinal}`;
      const a = carrier(seed, key + '/a', length);
      const b = carrier(seed, key + '/b', length);
      for (const [c, row] of signals.entries()) {
        const [wa, wb] = weights[c]!;
        for (let i = 0; i < length; i++) row[start + i] = row[start + i]! + wa * a[i]! + wb * b[i]!;
      }
    }
  }
  return { signals, spans };
}

/** Use the actual recording's ECG and R times. Zero degrees points right,
 * positive angles rotate anteriorly. Peak is across the full unshifted
 * field including mastoids. Delay crops the tail without wrap or rescaling.
 * Spans identify R markers only. The PQRST waveform runs continuously. */
export function ecg(wave: Float64Array, peaks: readonly number[], p: Params, n = N): ArtifactTrack {
  if (wave.length !== n) throw new Error('ECG must cover the mixer epoch.');
  const delay = samples(p.delay!);
  const angle = p.axis! * Math.PI / 180; // @lit-ok degrees to radians
  const weights = ALL_POSITIONS.map(({ x, y }) => x * Math.cos(angle) + y * Math.sin(angle));
  let peak = 0;
  for (const v of wave) peak = Math.max(peak, Math.abs(v));
  const gain = peak ? p.uv! / (peak * Math.max(...weights.map(Math.abs))) : 0;
  const signals = blank(n);
  for (const [c, row] of signals.entries()) {
    const scale = gain * weights[c]!;
    for (let i = delay; i < n; i++) row[i] = scale * wave[i - delay]!;
  }
  const spans = peaks.map(time => Math.round(time * FS) + delay)
    .filter(start => start >= 0 && start < n)
    .map(start => ({ start, end: start + 1 }));
  return { signals, spans };
}
