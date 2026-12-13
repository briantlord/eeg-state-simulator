/** Identity of a synthesis in this application build. Display and filters are downstream.
 * This is an in-memory cache key only. Persistent exports retain the full recipe and digests.
 */
import { GENERATOR_VERSION, scalarValue } from '../core/registry.ts';
import { releasedOptions, RELEASE_PROFILE_ID } from '../core/release.ts';
import { isRegionalModel, resolveSpectrum } from '../core/spectrum.ts';
import { assertSeed, assertSignalDimensions } from '../core/validation.ts';
import type { FullBandOptions } from './fullband.ts';

export function recordingKey(options: FullBandOptions): string {
  const { seed, state, durationS } = options;
  const fs = scalarValue('fs');
  const n = Math.round(durationS * fs);
  const o = releasedOptions(options.compose);
  assertSeed(seed);
  assertSignalDimensions(n, fs, o.snrDb!);
  if (o.participantSeed !== undefined) {
    assertSeed(o.participantSeed);
    if (!isRegionalModel(o.spectralModel)) throw new Error('Participant requires a regional model');
  }
  // All fitted N1/N2/REM options resolve to the same HMC recipe. Waking EEG
  // has just one recipe. Keep N3 models distinct, even for a neutral prototype.
  const fitted = resolveSpectrum(state, o.spectralModel);
  const model = !fitted ? 'reference' : state === 'n3' ? o.spectralModel : 'hmc-v3';
  return JSON.stringify({
    version: GENERATOR_VERSION, profile: RELEASE_PROFILE_ID, fs, n, state, seed, model,
    participantSeed: state === 'n3' ? o.participantSeed : undefined,
    respirationMode: o.respirationMode, movementArtifact: o.movementArtifact,
    amplitudeModulation: o.amplitudeModulation, chiModulation: o.chiModulation,
    eventRespirationCoupling: o.eventRespirationCoupling, snrDb: o.snrDb,
    infraSlowCortical: o.infraSlowCortical, infraSlowModulation: o.infraSlowModulation,
    lineNoise: o.lineNoise, lineFreqHz: o.lineNoise ? o.lineFreqHz : undefined,
  });
}
