import { CHANNELS } from '../core/generators/projection.ts';
import { scalarValue } from '../core/registry.ts';
import { parseRecipe, preset, type ArtifactId, type Recipe, type Signals } from '../mixer/model.ts';
import { HIGH_PASS, LOW_PASS, NOTCH, type Filters } from './filters.ts';

export const LAB_SCHEMA = 'eeg-processing-lab-v1';
export type Target = 'underlying' | 'neural';
export interface Settings {
  filters: Filters;
  threshold: number;
  padMs: number;
  ica: boolean;
  excluded: number[];
  target: Target;
}
export interface Experiment {
  schema: typeof LAB_SCHEMA;
  recipe: Recipe;
  settings: Settings;
}
export interface LabPlot {
  target: Signals;
  contaminated: Signals;
  processed: Signals;
  error: Signals;
  rejected: Uint8Array;
}
export interface ComponentView {
  map: Float64Array;
  activation: Float64Array;
  kurtosis: number;
  converged: boolean;
  correlation: number | null;
}
export interface Score {
  before: number | null;
  after: number | null;
  residual: number | null;
  distortion: number | null;
  neuralChange: number | null;
  relativeChange: number | null;
  lostEnergy: number | null;
}
export interface Result extends LabPlot {
  residual: Signals;
  distortion: Signals;
  neuralChange: Signals;
  retained: number;
  scores: Score[];
  overall: Score;
  components: ComponentView[];
  added: ArtifactId[];
  recording: boolean;
}

export function defaults(): Settings {
  return {
    filters: { highpass: 0, lowpass: 0, notch: 0 },
    threshold: 0, padMs: 100, // @lit-ok initial padding in ms when rejection enabled
    target: 'underlying', ica: false, excluded: [],
  };
}
export function experiment(recipe: Recipe): Experiment {
  return { schema: LAB_SCHEMA, recipe: structuredClone(recipe), settings: defaults() };
}

export const EXAMPLES = {
  blink: 'Blinks + 60 Hz hum',
  motion: 'Muscle bursts + pops',
  drift: 'Drift + ECG pickup',
  control: 'No added artifacts',
};
export type Example = keyof typeof EXAMPLES;
export function example(name: Example): Experiment {
  const e = experiment(preset('wake_ec', scalarValue('snr_calibration_seed'), 'linked-mastoid'));
  const { strips } = e.recipe;
  switch (name) {
    case 'blink':
      strips.blink.mute = strips.mains.mute = false;
      strips.mains.params.uv = 18; // @lit-ok illustrative pickup level for the lab demonstration
      e.settings.filters.notch = NOTCH.at(-1)!;
      break;
    case 'motion':
      strips.emg.mute = strips.pop.mute = false;
      strips.pop.params.lead = CHANNELS.indexOf('T3');
      e.settings.threshold = 90; // @lit-ok illustrative rejection threshold in microvolts
      break;
    case 'drift':
      strips.drift.mute = strips.ecg.mute = false;
      e.settings.filters.highpass = HIGH_PASS[1]!;
      break;
    case 'control': break;
  }
  return e;
}

function fields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      keys.length !== Object.keys(value).length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new Error('Unexpected or missing processing settings.');
  }
  return value as Record<string, unknown>;
}
export const MAX_THRESHOLD = 500; // @lit-ok upper bound of the rejection control in microvolts
export const MAX_PADDING = 500; // @lit-ok padding control limit in milliseconds
function setting(value: unknown, max: number) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error('Processing control is out of range.');
  }
  return value;
}
function frequency(value: unknown, menu: readonly number[]) {
  if (typeof value !== 'number' || !menu.includes(value)) throw new Error('Unsupported filter setting.');
  return value;
}
export function parseExperiment(value: unknown): Experiment {
  if (!value || typeof value !== 'object' || !('schema' in value) || value.schema !== LAB_SCHEMA) {
    return experiment(parseRecipe(value));
  }
  const file = fields(value, ['schema', 'recipe', 'settings']);
  const recipe = parseRecipe(file.recipe);
  const { filters, ica, excluded, threshold, padMs, target } =
    fields(file.settings, ['filters', 'ica', 'excluded', 'threshold', 'padMs', 'target']);
  const { highpass, lowpass, notch } = fields(filters, ['highpass', 'lowpass', 'notch']);
  if (typeof ica !== 'boolean' || !Array.isArray(excluded) || (!ica && excluded.length) ||
      new Set(excluded).size !== excluded.length || excluded.length > CHANNELS.length ||
      (target !== 'underlying' && target !== 'neural')) throw new Error('Invalid lab settings.');
  return { schema: LAB_SCHEMA, recipe, settings: {
    filters: { highpass: frequency(highpass, HIGH_PASS), lowpass: frequency(lowpass, LOW_PASS),
      notch: frequency(notch, NOTCH) },
    threshold: setting(threshold, MAX_THRESHOLD), padMs: setting(padMs, MAX_PADDING),
    target, ica, excluded: excluded.map(i => setting(i, CHANNELS.length - 1)).sort((a, b) => a - b),
  } };
}
