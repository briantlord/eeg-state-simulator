/** Frozen empirical fit. The registry documents the procedure under sleep_spectral_fit_v3. */
import model from '../../prep/fixtures/spectral_model_v3.json' with { type: 'json' };
import type { StateId } from './types/state.ts';

export interface SpectralRecipe {
  readonly chi: number;
  /** Knee parameter in generator units, k = frequencyHz ** chi. */
  readonly k: number;
  readonly fastKneeHz: number;
  readonly fastFraction: number;
  readonly backgroundScale: number;
  readonly rhythms: Readonly<Record<string, number>>;
}

export type SleepModel = 'hmc-v3' | 'hmc-v4' | 'regional-v5' | 'traveling-v6' | 'adaptive-v7' | 'individual-v8';

export function isRegionalModel(model: unknown): model is 'regional-v5' | 'traveling-v6' | 'adaptive-v7' | 'individual-v8' {
  return model === 'regional-v5' || model === 'traveling-v6' || model === 'adaptive-v7' || model === 'individual-v8';
}

export function resolveSpectrum(
  state: StateId, requested?: SleepModel, override?: SpectralRecipe,
): SpectralRecipe | undefined {
  if (requested !== undefined && ((requested !== model.id && requested !== 'hmc-v4' && !isRegionalModel(requested)) || override)) {
    throw new Error('Unknown or conflicting sleep spectral model');
  }
  if (!requested && !override) return undefined;
  if (state === 'wake_eo' || state === 'wake_ec') {
    if (override) throw new Error('Sleep spectral override is unavailable in wake');
    return undefined;
  }
  const states: Partial<Record<StateId, SpectralRecipe>> = model.states;
  const r = override ?? states[state];
  if (!r || ![r.chi, r.k, r.fastKneeHz].every(v => Number.isFinite(v) && v > 0) ||
      !Number.isFinite(r.fastFraction) || r.fastFraction < 0 || r.fastFraction >= 1 ||
      ![r.backgroundScale, ...Object.values(r.rhythms)].every(v => Number.isFinite(v) && v >= 0)) {
    throw new RangeError('Invalid sleep spectral fit');
  }
  return r;
}
