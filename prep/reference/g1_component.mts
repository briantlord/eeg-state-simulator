/** Emit one isolated aperiodic source for G1a, without projection or other EEG mechanisms. */
import { synthesizeAperiodic } from '../../src/core/generators/aperiodic.ts';
import { Rng } from '../../src/core/rng/xoshiro128pp.ts';
import { assertSeed, assertSignalDimensions } from '../../src/core/validation.ts';

const [seed, samples, fs, chi, k] = process.argv.slice(2, 7).map(Number);
const stream = process.argv[7];
if (seed === undefined || samples === undefined || fs === undefined ||
    chi === undefined || k === undefined || !Number.isFinite(chi) || chi <= 0 ||
    !Number.isFinite(k) || k <= 0 || !stream) {
  throw new Error('Expected seed, samples, fs, chi, k and stream');
}
assertSeed(seed);
assertSignalDimensions(samples, fs, 0);
const signal = synthesizeAperiodic(Rng.substream(seed, stream), samples, { chi, k, rmsUv: 1 }, fs);
if (!signal.every(Number.isFinite)) throw new Error('Nonfinite G1 source');
const bytes = Buffer.alloc(signal.byteLength);
signal.forEach((sample, i) => bytes.writeDoubleLE(sample, i * signal.BYTES_PER_ELEMENT));
process.stdout.write(bytes);
