/** Runtime limits shared by the simulator, browser and exporters. */
import { bandEdges } from './registry.ts';

export const MAX_SEED = 0xffff_ffff; // @lit-ok xoshiro stream derivation takes a uint32
export const MAX_RECORD_SAMPLES = 2 ** 20; // @lit-ok bound whole-record FFTs and multichannel allocations

export function assertSeed(seed: number): void {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED) {
    throw new RangeError(`Seed must be an unsigned 32-bit integer (0..${MAX_SEED})`);
  }
}

/** Shared by synthesis and the tilt filter designed for the same broadband analysis. */
export function assertAnalysisRate(fs: number): void {
  if (!Number.isFinite(fs) || fs <= 2 * bandEdges('fit_band_broad').hi || fs > MAX_RECORD_SAMPLES) {
    throw new RangeError('Sampling rate must support the analysis band and fit the allocation limit');
  }
}

/** Check before allocating any component or converting the requested gain into a voltage. */
export function assertSignalDimensions(
  nSamples: number, fs: number, snrDb: number, options: { allowMutedSources?: boolean } = {},
): void {
  if (!Number.isSafeInteger(nSamples) || nSamples < 1 || nSamples > MAX_RECORD_SAMPLES) {
    throw new RangeError(`Sample count must be a positive integer at most ${MAX_RECORD_SAMPLES}`);
  }
  assertAnalysisRate(fs);
  // Research ablations can request exact zero source gain. JSON exporters require finite SNR.
  if (options.allowMutedSources && snrDb === -Infinity) return;
  const gain = 10 ** (snrDb / 20); // @lit-ok dB to voltage ratio
  const power = gain * gain;
  if (!Number.isFinite(snrDb) || !Number.isFinite(power) || !Number.isFinite(1 / power)) {
    throw new RangeError('SNR must give a finite, representable gain and power ratio');
  }
}
