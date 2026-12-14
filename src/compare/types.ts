import { bandEdges } from '../core/registry.ts';
import type { Settings, Score } from '../lab/model.ts';
import type { BaseId, Recipe } from '../mixer/model.ts';

export const MAX_TRIALS = 20; // @lit-ok bounded interactive jobs
export const MAX_VALUES = 10; // @lit-ok maximum sweep width

export const bands = {
  delta: bandEdges('delta_band'),
  theta: bandEdges('theta_band'),
  alpha: bandEdges('alpha_band'),
  sigma: bandEdges('spindle_band'),
  beta: bandEdges('beta_band'),
};
export type Band = keyof typeof bands;
export type Parameter = 'threshold' | 'highpass' | 'lowpass' | 'notch';
export interface Plan {
  recipe: Recipe;
  a: Settings;
  b: Settings;
  lead: number;
  source: BaseId;
  band?: Band;
  trials: number;
  sweep?: { parameter: Parameter; values: number[] };
  /** Required consent for a kurtosis-rank heuristic across different ICA fits. */
  rankRule?: boolean;
}

export interface Spectrum {
  peak: number | null;
  power: number | null;
}

export interface Metrics {
  /** Pooled across electrodes, evaluated only on common retained times. */
  score: Score;
  /** The following coverage measures describe this arm's own mask. */
  retained: number;
  lostEnergy: number | null;
  sourceChange: number | null;
  sourceRelative: number | null;
  spectrum: Spectrum;
  timingMs: number | null;
  eventError: number | null;
  components: number;
  /** One-based display ranks. Settings.excluded are zero-based. */
  unconverged: number[];
}

export interface Row {
  seed: number;
  artifactSeed: number;
  value: number | null;
  samples: number;
  common: number;
  events: number;
  usableEvents: number;
  windows: number;
  target: Spectrum;
  a: Metrics;
  b: Metrics;
}

export interface Trace {
  target: Float64Array;
  a: Float64Array;
  b: Float64Array;
  rejectedA: Uint8Array;
  rejectedB: Uint8Array;
}

export interface Request { revision: number; plan: Plan }
export type Progress = { row: Row; done: number; total: number; trace?: Trace };
export type Response = { revision: number } & (Progress | { error: string });
