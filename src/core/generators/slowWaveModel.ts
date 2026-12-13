/** N3 candidate and independent fitting controls, registered as n3_joint_v4. */
import frozen from '../../../prep/fixtures/n3_model_v4.json' with { type: 'json' };
import { Rng } from '../rng/xoshiro128pp.ts';

export interface SlowWaveModel {
  readonly ratePerMin: number;
  readonly amplitudeScale: number;
  readonly periodScale: number;
  readonly trainProbability: number;
  readonly envelopeDepth: number;
  readonly envelopeKnotS: number;
  readonly deltaScale: number;
}

export const N3_MODEL: SlowWaveModel = Object.freeze(frozen.recipe);

export function validateSlowModel(model: SlowWaveModel): void {
  const { ratePerMin, amplitudeScale, periodScale, trainProbability, envelopeDepth,
          envelopeKnotS, deltaScale } = model;
  if (![ratePerMin, amplitudeScale, periodScale, trainProbability, envelopeDepth,
        envelopeKnotS, deltaScale].every(Number.isFinite) ||
      ratePerMin <= 0 || amplitudeScale <= 0 || periodScale <= 0 || envelopeKnotS <= 0 ||
      deltaScale <= 0 || trainProbability < 0 || trainProbability >= 1 || envelopeDepth < 0 ||
      !Number.isFinite(Math.exp(envelopeDepth))) {
    throw new RangeError('Invalid N3 slow-wave recipe');
  }
}

/** Smooth interpolation between random bounded log gains. The random clock offset
 * keeps knots independent of the start of recording. No epoch normalization.
 */
export function slowEnvelope(seed: number, n: number, fs: number, model: SlowWaveModel,
                             stream = 'n3/slow_envelope'): Float64Array {
  validateSlowModel(model);
  const rng = Rng.substream(seed, stream);
  const interval = model.envelopeKnotS * fs;
  if (interval < 1 || !Number.isFinite(interval)) throw new RangeError('Invalid slow-envelope interval');
  let phase = rng.nextFloat();
  let a = Math.tanh(rng.normal()), b = Math.tanh(rng.normal());
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = (1 - Math.cos(Math.PI * phase)) / 2;
    out[i] = Math.exp(model.envelopeDepth * (a + w * (b - a)));
    phase += 1 / interval;
    if (phase >= 1) {
      phase -= 1;
      a = b;
      b = Math.tanh(rng.normal());
    }
  }
  return out;
}
