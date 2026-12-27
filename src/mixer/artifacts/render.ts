import { ALL_CHANNELS } from '../../core/generators/projection.ts';
import { provisionalValue } from '../../core/registry.ts';
import { Rng } from '../../core/rng/xoshiro128pp.ts';
import { blank, FS, N, type ArtifactId, type Params } from '../model.ts';
import { electrode } from './electrodes.ts';
import { ocular } from './ocular.ts';
import { ecg, emg } from './physiology.ts';
import type { ArtifactTrack, Span } from './types.ts';

/** Reuse the released per-lead pickup streams. At the default level with
 * harmonic off, this is the existing optional line-noise component. */
function mains(seed: number, p: Params, n: number): ArtifactTrack {
  const signals = blank(n);
  const variation = provisionalValue('line_noise_gain_cv');
  const w = 2 * Math.PI * p.hz! / FS;
  const second = p.harmonic! / 100;
  if (second && 2 * p.hz! >= FS / 2) throw new Error('Mains harmonic exceeds the sampling limit.');
  for (const [c, row] of signals.entries()) {
    const rng = Rng.substream(seed, 'line_noise/' + ALL_CHANNELS[c]);
    const phase = rng.uniform(0, 2 * Math.PI);
    const gain = Math.max(0, p.uv! * (1 + variation * rng.normal()));
    for (let i = 0; i < n; i++) {
      const a = w * i + phase;
      row[i] = gain * (Math.sin(a) + second * Math.sin(2 * a));
    }
  }
  return { signals, spans: [] };
}

export function generateArtifact(id: ArtifactId, seed: number, p: Params,
  epoch: { ecg: Float64Array; rPeaks: readonly number[] }, n = N, clips?: readonly Span[]): ArtifactTrack {
  switch (id) {
    case 'blink': case 'saccade': return ocular(id, seed, p, n, clips);
    case 'emg': return emg(seed, p, n, clips);
    case 'ecg': return ecg(epoch.ecg, epoch.rPeaks, p, n);
    case 'pop': case 'drift': case 'contact': return electrode(id, seed, p, n, clips);
    case 'mains': return mains(seed, p, n);
  }
}
