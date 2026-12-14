/** Versioned controls for the interactive sandbox. Slider limits are editing
 * ranges, never parameter estimates or inputs to the Reference release. */
import { ARTIFACTS, CONTROLS, DEFAULTS, LABELS, type ArtifactId } from './artifacts/catalog.ts';
export { ARTIFACTS, type ArtifactId };
import { ALL_CHANNELS } from '../core/generators/projection.ts';
import { bandEdges, provisionalValue, scalarValue } from '../core/registry.ts';
import { STATE_IDS, type StateId } from '../core/types/state.ts';
import { assertSeed } from '../core/validation.ts';
import { REFERENCE_LABEL, type ReferenceMode } from '../analysis/referencing.ts';
import { kneeFrequencyOf } from '../core/generators/aperiodic.ts';

export const FS = scalarValue('fs');
export const SECONDS = 30; // @lit-ok one mixer editing window in seconds
export const N = SECONDS * FS;
const V1 = 'eeg-source-mixer-v1';
export const SCHEMA = 'eeg-source-mixer-v2';
export const IDS = ['alpha', 'beta', 'theta', 'delta', 'spindles', 'events', 'background', 'infra', 'connectivity', 'recording'] as const;
export const TRACKS = [...IDS, ...ARTIFACTS] as const;
export type BaseId = typeof IDS[number];
export type SourceId = typeof TRACKS[number];

export function isArtifact(id: SourceId): id is ArtifactId {
  return ARTIFACTS.some(key => key === id);
}
export type Signals = Float64Array[];
export type Bank = Record<BaseId, Signals>;
export type Params = Record<string, number>;
export interface Strip { gain: number; mute: boolean; solo: boolean; params: Params }
export interface Recipe {
  schema: typeof SCHEMA;
  state: StateId;
  seed: number;
  artifactSeed: number;
  bypass: boolean;
  reference: ReferenceMode;
  strips: Record<SourceId, Strip>;
}

export function blank(): Signals {
  return ALL_CHANNELS.map(() => new Float64Array(N));
}

export const NAMES: Record<SourceId, string> = {
  alpha: 'Alpha', beta: 'Beta', theta: 'Theta', delta: 'Delta', background: 'Aperiodic',
  infra: 'Infra-slow', spindles: 'Spindles', events: 'Sleep events', connectivity: 'Connectivity',
  recording: 'Recording', ...LABELS,
};

export const LEAD: Record<StateId, SourceId> = {
  wake_ec: 'alpha', wake_eo: 'beta', n1: 'theta', n2: 'spindles', n3: 'delta', rem: 'theta',
};

export const MAX_GAIN = 3; // @lit-ok mixer fader extent
export const GAIN_STEP = 0.05; // @lit-ok fader precision
export type Dial = [key: string, label: string, unit: string, min: number, max: number, step: number];
const focus: Dial = ['focus', 'Frontal emphasis', '%', -100, 100, 5]; // @lit-ok signed balance control in percent
export const DIALS: Record<SourceId, Dial[]> = {
  alpha: [
    ['hz', 'Peak', 'Hz', 7, 14, 0.1], // @lit-ok editor range and resolution
    ['bandwidth', 'Sharp bandwidth', 'Hz', 0.2, 4, 0.1], // @lit-ok editor range and resolution
    ['burst', 'Extra burstiness', '%', 0, 100, 5], // @lit-ok percent slider
  ],
  beta: [['hz', 'Band center', 'Hz', 13, 30, 0.5], focus], // @lit-ok editor range and resolution
  theta: [['hz', 'Band center', 'Hz', 4, 8, 0.1], focus], // @lit-ok editor range and resolution
  delta: [
    ['hz', 'Band center', 'Hz', 0.75, 3.5, 0.05], // @lit-ok editor range and resolution
    ['delay', 'Posterior delay', 'ms', -250, 250, 5], // @lit-ok signed delay control
  ],
  spindles: [
    ['density', 'Density', '/min', 0, 24, 2], // @lit-ok one event per step in a half-minute window
    ['duration', 'Duration', '×', 0.5, 2, 0.05], // @lit-ok relative editing limits
    ['shift', 'Frequency shift', 'Hz', -3, 3, 0.1], // @lit-ok editor range and resolution
  ],
  background: [
    ['exponent', 'Exponent', '', 0.5, 4, 0.05], // @lit-ok editor range and resolution
    ['knee', 'Knee', 'Hz', 0, 35, 0.1], // @lit-ok editor range and resolution
    ['offset', 'Power offset', 'dB', -15, 15, 0.5], // @lit-ok gain control
  ],
  infra: [
    ['hz', 'Voltage frequency', 'Hz', 0, 0.1, 0.01], // @lit-ok editor range and resolution
    ['depth', 'Modulation depth', '', 0, 1, 0.05], // @lit-ok editor range and resolution
  ],
  connectivity: [
    ['hz', 'Pair frequency', 'Hz', 4, 30, 0.5], // @lit-ok editor range and resolution
    ['sync', 'Synchrony', '%', 0, 100, 5], // @lit-ok percent slider
    ['lag', 'Target lag', '°', -180, 180, 5], // @lit-ok signed phase slider
    ['strength', 'Coupling', '%', 0, 100, 5], // @lit-ok percent slider
  ],
  events: [], recording: [], ...CONTROLS,
};

export function backgroundDefaults(state: StateId): Params {
  const exponent = provisionalValue(`chi_${state}`);
  const knee = kneeFrequencyOf(provisionalValue(`k_${state}`), exponent);
  return { exponent, knee, offset: 0 };
}

function center(key: 'beta_band'|'theta_band'|'delta_band') {
  const { lo, hi } = bandEdges(key);
  return (lo + hi) / 2;
}

export function preset(state: StateId, seed: number, reference: ReferenceMode): Recipe {
  assertSeed(seed);
  const nrem = state === 'n1' || state === 'n2' || state === 'n3';
  const sleepEvents = state === 'n2' || state === 'n3';
  const depth = provisionalValue(nrem ? 'isf_pac_depth_nrem' :
    state === 'rem' ? 'isf_pac_depth_rem' : 'isf_pac_depth_wake');
  const strip = (on: boolean, params: Params = {}): Strip => ({ gain: 1, mute: !on, solo: false, params });
  const artifacts = Object.fromEntries(ARTIFACTS.map(key =>
    [key, strip(false, { ...DEFAULTS[key] })])) as Record<ArtifactId, Strip>;
  return { schema: SCHEMA, state, seed, artifactSeed: seed, bypass: false, reference, strips: {
    alpha: strip(state === 'wake_ec' || state === 'rem', {
      hz: scalarValue('alpha_peak'), bandwidth: provisionalValue('alpha_bandwidth_sharp'), burst: 0,
    }),
    beta: strip(state === 'wake_eo', { hz: center('beta_band'), focus: 0 }),
    theta: strip(nrem || state === 'rem', { hz: center('theta_band'), focus: 0 }),
    delta: strip(state === 'n3', { hz: center('delta_band'), delay: 0 }),
    spindles: strip(sleepEvents, { density: sleepEvents ? 0 : 4, duration: 1, shift: 0 }), // @lit-ok initial two-event insert
    events: strip(sleepEvents),
    background: strip(true, backgroundDefaults(state)),
    infra: strip(true, { hz: 0, depth }),
    connectivity: strip(false, { hz: scalarValue('alpha_peak'), sync: 80, lag: 45, strength: 60 }), // @lit-ok illustrative initial dial positions for optional pair
    recording: strip(true), ...artifacts,
  } };
}

export function audible(recipe: Recipe, id: SourceId) {
  // Bypassing also suspends artifact solos so the underlying EEG is audible.
  if (recipe.bypass && isArtifact(id)) return false;
  const s = recipe.strips[id];
  const candidates = recipe.bypass ? IDS : TRACKS;
  return !s.mute && s.gain > 0 && (s.solo || !candidates.some(key => recipe.strips[key].solo));
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error('Unexpected or missing fields in mixer preset.');
  }
  return value as Record<string, unknown>;
}

function number(v: unknown, min: number, max: number, step: number, initial: number) {
  if (typeof v === 'number' && v === initial) return v; // native knee need not lie on the slider grid
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max ||
      Math.abs((v - min) / step - Math.round((v - min) / step)) > 1e-8) { // @lit-ok slider rounding tolerance
    throw new Error('Invalid mixer control value.');
  }
  return Number((min + step * Math.round((v - min) / step)).toFixed(8)); // @lit-ok canonical slider precision
}

/** Rebuild from a known schema. Never copy arbitrary properties into UI state. */
export function parseRecipe(value: unknown): Recipe {
  const legacy = !!value && typeof value === 'object' && 'schema' in value && value.schema === V1;
  const keys = ['schema', 'state', 'seed', 'reference', 'strips'];
  const { schema, state, seed, reference, strips, bypass, artifactSeed } =
    object(value, legacy ? keys : [...keys, 'artifactSeed', 'bypass']);
  if ((!legacy && schema !== SCHEMA) || typeof state !== 'string' || !STATE_IDS.includes(state as StateId) ||
      typeof seed !== 'number' || typeof reference !== 'string' || !Object.hasOwn(REFERENCE_LABEL, reference)) {
    throw new Error('Choose a valid source mixer v1 or v2 preset.');
  }
  const result = preset(state as StateId, seed, reference as ReferenceMode);
  if (!legacy) {
    if (typeof bypass !== 'boolean' || typeof artifactSeed !== 'number') {
      throw new Error('Invalid artifact settings.');
    }
    assertSeed(artifactSeed);
    result.bypass = bypass;
    result.artifactSeed = artifactSeed;
  }
  const ids = legacy ? IDS : TRACKS;
  const rows = object(strips, ids);
  for (const id of ids) {
    const row = object(rows[id], ['mute', 'solo', 'gain', 'params']);
    const target = result.strips[id];
    if (typeof row.mute !== 'boolean' || typeof row.solo !== 'boolean' || (row.mute && row.solo)) {
      throw new Error('Invalid mute or solo setting.');
    }
    if (id === 'events' && target.mute && (!row.mute || row.solo)) {
      throw new Error('Sleep events require an N2 or N3 preset.');
    }
    target.mute = row.mute;
    target.solo = row.solo;
    target.gain = number(row.gain, 0, MAX_GAIN, GAIN_STEP, 1);
    const params = object(row.params, Object.keys(target.params));
    for (const [key, , , min, max, step] of DIALS[id]) {
      target.params[key] = number(params[key], min, max, step, target.params[key]!);
    }
  }
  return result;
}
