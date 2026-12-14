/** These editing ranges are illustrative. They never change Reference settings. */
import { ALL_CHANNELS } from '../../core/generators/projection.ts';
import { enumValue, provisionalValue } from '../../core/registry.ts';
import type { Dial, Params } from '../model.ts';

export const ARTIFACTS = ['blink','saccade','emg','ecg','pop','drift','contact','mains'] as const;
export type ArtifactId = typeof ARTIFACTS[number];

export const LABELS: Record<ArtifactId, string> = {
  blink: 'Blinks', saccade: 'Saccades', emg: 'Muscle · EMG', ecg: 'ECG pickup',
  pop: 'Electrode pops', drift: 'Drift', contact: 'Poor contact', mains: 'Mains hum',
};

export const HELP: Record<ArtifactId, string> = {
  blink: 'A fast rise and slower recovery at both frontal poles. Inspect Fp1 or Fp2.',
  saccade: 'Horizontal gaze shifts have opposite signs at F7 and F8. Rightward shifts are positive at F8.',
  emg: 'Temporal muscle bursts. Move balance left toward T3 or right toward T4. Level is burst RMS at the stronger temple.',
  ecg: 'Pickup follows this recording’s ECG. The positive pole points right at 0° and forward at 90°. Markers follow delayed R peaks.',
  pop: 'An abrupt electrode shift decays back to baseline. Decay is one time constant. Each pop lasts three time constants.',
  drift: 'Slow baseline wander on one electrode. Rate is nominal. A 30 s window may contain only part of a cycle.',
  contact: 'Intermittent local noise and baseline changes. The underlying EEG remains intact during the noisy interval.',
  mains: 'Line pickup varies in phase and strength across electrodes. The second harmonic is twice the mains frequency.',
};

const lead: Dial = ['lead', 'Electrode', '', 0, ALL_CHANNELS.length - 1, 1];
const rate = (max: number): Dial => ['rate', 'Events', '/min', 2, max, 2];
const peak: Dial = ['uv', 'Peak', 'µV', 5, 250, 5]; // @lit-ok synthetic eye artifact slider limits and step
const rms: Dial = ['uv', 'RMS', 'µV', 1, 200, 1]; // @lit-ok electrode test amplitude limits
const lines = enumValue('line_freq').map(Number);
export const CONTROLS: Record<ArtifactId, Dial[]> = {
  blink: [rate(40), peak, ['width', 'Duration', 'ms', 100, 600, 10]], // @lit-ok editor limits and steps
  saccade: [
    rate(40), peak, ['hold', 'Gaze hold', 'ms', 100, 1200, 10], // @lit-ok editor limits and steps
    ['direction', 'Direction', '', -1, 1, 1],
  ],
  emg: [
    rate(24), ['uv', 'Burst RMS', 'µV', 1, 100, 1], // @lit-ok editor limits
    ['duration', 'Duration', 'ms', 100, 2000, 50], // @lit-ok duration editor limits and step
    ['side', 'Balance', '%', -100, 100, 5], // @lit-ok left to right percent balance
  ],
  ecg: [
    ['uv', 'Peak', 'µV', 1, 100, 1], // @lit-ok amplitude control
    ['axis', 'Axis', '°', -180, 180, 5], // @lit-ok signed angle control
    ['delay', 'Delay', 'ms', 0, 150, 5], // @lit-ok delay editor limits and step
  ],
  pop: [
    lead, rate(12), ['uv', 'Peak', 'µV', 10, 500, 5], // @lit-ok movement controls
    ['decay', 'Decay', 'ms', 100, 1500, 50], // @lit-ok decay editor limits and step
  ],
  drift: [lead, rms, ['hz', 'Rate', 'Hz', 0.02, 0.5, 0.01]], // @lit-ok drift rate editor limits and step
  contact: [lead, rate(16), rms, ['duration', 'Duration', 'ms', 100, 3000, 50]], // @lit-ok contact controls
  mains: [
    ['hz', 'Mains', 'Hz', lines[0]!, lines[1]!, lines[1]! - lines[0]!],
    ['uv', 'Nominal peak', 'µV', 1, 100, 1], // @lit-ok interference amplitude limits
    ['harmonic', 'Second harmonic', '%', 0, 100, 5], // @lit-ok amplitude ratio editor
  ],
};

export const DEFAULTS: Record<ArtifactId, Params> = {
  blink: { rate: 12, width: 300, uv: 100 }, // @lit-ok initial illustrative settings, all artifacts muted
  saccade: { rate: 8, hold: 500, uv: 50, direction: 0 }, // @lit-ok example eye movements
  emg: { rate: 8, duration: 650, side: 0, uv: 25 }, // @lit-ok example muscle bursts
  ecg: { uv: 15, axis: 45, delay: 0 }, // @lit-ok example ECG pickup
  pop: { lead: ALL_CHANNELS.indexOf('Fp1'), rate: 4, uv: 150, decay: 500 }, // @lit-ok example electrode motion
  drift: { lead: ALL_CHANNELS.indexOf('Pz'), uv: 40, hz: 0.1 }, // @lit-ok example drift
  contact: { lead: ALL_CHANNELS.indexOf('T3'), rate: 6, uv: 40, duration: 900 }, // @lit-ok example intermittent contact
  mains: { hz: lines[1]!, uv: provisionalValue('line_noise_amp'), harmonic: 0 },
};

export function options(id: ArtifactId, key: string): [number, string][] | undefined {
  if (key === 'lead') return ALL_CHANNELS.map((name, i) => [i, name]);
  if (key === 'direction') return [[-1,'Left'], [0,'Alternating'], [1,'Right']];
  if (id === 'mains' && key === 'hz') return lines.map(hz => [hz, hz + ' Hz']);
  return undefined;
}
