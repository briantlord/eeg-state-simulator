/**
 * Validate and resolve the optional experimental sleep-model cascade
 * (hmc-v3 -> hmc-v4 -> regional-v5 -> traveling-v6 -> adaptive-v7 -> individual-v8)
 * and the aperiodic background spectral parameters for one recording.
 */
import { assertSeed } from '../validation.ts';
import type { StateId } from '../types/state.ts';
import { provisionalValue } from '../registry.ts';
import { resolveSpectrum, isRegionalModel, type SpectralRecipe, type SleepModel } from '../spectrum.ts';
import {
  INDIVIDUAL_MODEL, individualTruth, type IndividualRecipe, type IndividualTruth,
} from './individualModel.ts';
import {
  ADAPTIVE_MODEL, adaptiveTruth, type AdaptiveCandidate, type AdaptiveTruth,
} from './adaptiveModel.ts';
import { travelingDrives, TRAVELING_MODEL, type TravelingRecipe } from './travelingModel.ts';
import { N3_MODEL, slowEnvelope, type SlowWaveModel } from './slowWaveModel.ts';
import {
  REGIONAL_MODEL, regionalDrives, regionalTruth, type RegionalRecipe, type RegionalTruth,
} from './regionalModel.ts';

export interface SleepModelOptions {
  readonly spectralModel?: SleepModel;
  readonly participantSeed?: number;
  readonly travelingOverride?: TravelingRecipe;
  readonly adaptiveOverride?: AdaptiveCandidate;
  readonly individualOverride?: IndividualRecipe;
  readonly regionalOverride?: RegionalRecipe;
  readonly slowWaveOverride?: SlowWaveModel;
  readonly spectralOverride?: SpectralRecipe;
  readonly slowOscRatePerMin?: number;
  readonly slowOscAmplitudePpUv?: number;
  readonly deltaAmplitudePpUv?: number;
  readonly backgroundGain?: number;
  readonly n3FastBackgroundFraction?: number;
  readonly n3FastBackgroundKneeHz?: number;
}

export interface ResolvedSleepModels {
  readonly spectrum: ReturnType<typeof resolveSpectrum>;
  readonly individualModel: IndividualTruth | undefined;
  readonly adaptiveModel: AdaptiveTruth | undefined;
  readonly travelingModel: TravelingRecipe | undefined;
  readonly travel: ReturnType<typeof travelingDrives> | undefined;
  readonly regionalModel: RegionalTruth | undefined;
  readonly slowModel: SlowWaveModel | undefined;
  readonly slowGain: Float64Array | undefined;
  readonly drives: ReturnType<typeof regionalDrives> | undefined;
  readonly chi: number;
  readonly knee: number;
  readonly fastShare: number;
  readonly fastChi: number;
  readonly fastKnee: number;
}

export function resolveSleepModels(
  seed: number,
  state: StateId,
  nSamples: number,
  fs: number,
  opts: SleepModelOptions,
): ResolvedSleepModels {
  const spectrum = resolveSpectrum(state, opts.spectralModel, opts.spectralOverride);
  if (opts.slowWaveOverride && (state !== 'n3' || opts.spectralModel || !opts.spectralOverride)) {
    throw new Error('Slow wave override requires an unnamed N3 spectral candidate');
  }
  if (opts.participantSeed !== undefined) {
    assertSeed(opts.participantSeed);
    if (!isRegionalModel(opts.spectralModel) && !opts.adaptiveOverride) {
      throw new Error('Participant seed requires regional-v5, traveling-v6, adaptive-v7 or individual-v8');
    }
  }
  if (opts.regionalOverride && (!opts.slowWaveOverride || opts.spectralModel ||
      opts.slowWaveOverride !== N3_MODEL)) {
    throw new Error('Regional override requires the unnamed, frozen N3 slow-wave recipe');
  }
  if (opts.travelingOverride && opts.regionalOverride !== REGIONAL_MODEL) {
    throw new Error('Traveling override requires the unnamed, frozen regional recipe');
  }
  if (opts.adaptiveOverride && opts.travelingOverride !== TRAVELING_MODEL) {
    throw new Error('Adaptive override requires the unnamed, frozen traveling recipe');
  }
  if (opts.individualOverride && (!opts.adaptiveOverride || opts.adaptiveOverride.sigmaGain !== undefined)) {
    throw new Error('Individual override requires an unnamed adaptive candidate without a scalar gain');
  }

  const individual = opts.individualOverride ??
    (state === 'n3' && opts.spectralModel === 'individual-v8' ? INDIVIDUAL_MODEL : undefined);
  const individualModel = individual ? individualTruth(individual, opts.participantSeed) : undefined;
  const adaptive = opts.adaptiveOverride?.recipe ??
    (state === 'n3' && (opts.spectralModel === 'adaptive-v7' || individual) ? ADAPTIVE_MODEL : undefined);
  const adaptiveModel = adaptive && opts.adaptiveOverride?.sigmaGain !== undefined
    ? { recipe: adaptive, sigmaGain: opts.adaptiveOverride.sigmaGain }
    : adaptive ? adaptiveTruth(adaptive, individualModel ? undefined : opts.participantSeed) : undefined;
  const travelingModel = opts.travelingOverride ??
    (state === 'n3' && (opts.spectralModel === 'traveling-v6' || adaptive) ? TRAVELING_MODEL : undefined);
  // v7 keeps the v6 sigma envelope, replacing broadband flattening and the
  // original three individual mode delays with band maps and signed fields.
  const baseTravel = adaptive
    ? { ...TRAVELING_MODEL, flatten: adaptive.flatten, waveShare: adaptive.baseWaveShare }
    : travelingModel;
  const travel = baseTravel ? travelingDrives(baseTravel, seed, nSamples, fs) : undefined;
  const regionalRecipe = opts.regionalOverride ??
    (state === 'n3' && isRegionalModel(opts.spectralModel) ? REGIONAL_MODEL : undefined);
  const regionalModel = regionalRecipe ? regionalTruth(regionalRecipe, opts.participantSeed) : undefined;
  const slowModel = opts.slowWaveOverride ??
    (state === 'n3' && (opts.spectralModel === 'hmc-v4' || regionalModel) ? N3_MODEL : undefined);
  if (slowModel && (opts.slowOscRatePerMin !== undefined || opts.slowOscAmplitudePpUv !== undefined ||
      opts.deltaAmplitudePpUv !== undefined || opts.backgroundGain !== undefined)) {
    throw new Error('Conflicting N3 amplitude or rate override');
  }

  const slowGain = slowModel ? slowEnvelope(seed, nSamples, fs, slowModel) : undefined;
  const drives = regionalModel ? regionalDrives(regionalModel, seed, fs, slowGain!) : undefined;
  const chi = spectrum?.chi ?? provisionalValue(`chi_${state}` as Parameters<typeof provisionalValue>[0]);
  const knee = spectrum?.k ?? provisionalValue(`k_${state}` as Parameters<typeof provisionalValue>[0]);
  const fastShare = spectrum?.fastFraction ?? (state === 'n3'
    ? (opts.n3FastBackgroundFraction ?? provisionalValue('background_fast_fraction_n3'))
    : 0);
  if (!Number.isFinite(fastShare) || fastShare < 0 || fastShare > 1) {
    throw new Error('compose: n3FastBackgroundFraction must be between 0 and 1');
  }
  const fastChi = chi;
  const fastKneeHz = spectrum?.fastKneeHz ?? opts.n3FastBackgroundKneeHz ??
    provisionalValue('background_fast_knee_n3');
  const fastKnee = Math.pow(fastKneeHz, fastChi);

  return {
    spectrum,
    individualModel,
    adaptiveModel,
    travelingModel,
    travel,
    regionalModel,
    slowModel,
    slowGain,
    drives,
    chi,
    knee,
    fastShare,
    fastChi,
    fastKnee,
  };
}
