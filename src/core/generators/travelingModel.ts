/** Experimental N3 mechanisms. Free parameters live in traveling_n3_v6.
 * Delays are applied to latent drives before instantaneous signed projection.
 */
import frozen from '../../../prep/fixtures/traveling_model_v6.json' with { type: 'json' };
import { Rng } from '../rng/xoshiro128pp.ts';
import { scalarValue } from '../registry.ts';
import { bandpassSections, filtfilt } from '../dsp/biquad.ts';
import { normalizeRms } from './aperiodic.ts';
import { synthesizeOscillation, synthesizeStochasticEnvelope, DEFAULT_ENVELOPE_DEPTH,
  DEFAULT_ENVELOPE_RATE_HZ } from './oscillations.ts';
import { CHANNELS, modesOf, weightsFor, type GeneratorId } from './projection.ts';
import type { Region } from './regionalModel.ts';

export type TravelingRecipe = Readonly<typeof frozen.recipe>;
export const TRAVELING_MODEL: TravelingRecipe = Object.freeze(frozen.recipe);
if (frozen.id !== 'traveling-v6' || frozen.stage !== 'frozen') {
  throw new Error('Expected frozen traveling-v6 recipe');
}

export function checkTraveling(r: TravelingRecipe): void {
  if (Object.keys(r).length !== Object.keys(TRAVELING_MODEL).length ||
      !Object.keys(TRAVELING_MODEL).every(k => Number.isFinite(r[k as keyof TravelingRecipe])) ||
      ![r.flatten,r.waveShare,r.forwardShare,r.sigmaMix].every(v => v >= 0 && v <= 1) ||
      !(r.sigmaDepth >= 0 && r.sigmaDepth < 1 && r.stepSeconds >= 0 && r.stepSeconds < 1) ||
      r.sigmaOrder !== TRAVELING_MODEL.sigmaOrder ||
      !(r.waveLoHz > 0 && r.waveLoHz < r.waveHiHz && r.waveHiHz < r.sigmaLoHz &&
        r.sigmaLoHz < r.sigmaHiHz && r.sigmaHiHz <= TRAVELING_MODEL.sigmaHiHz)) {
    throw new RangeError('Invalid traveling N3 recipe');
  }
}

const patches = ['background', 'delta', 'isf_sensorimotor', 'isf_posterior'] as const;
/** Partly flatten the spectrum of mode energies, within each family. The
 * sum of squared CAR loadings is invariant for uncorrelated unit drives. */
export function modeGains(flatten: number): Map<GeneratorId, number> {
  const gains = new Map<GeneratorId, number>();
  for (const patch of patches) {
    const modes = modesOf(patch);
    const energies = modes.map(id => {
      const w = weightsFor(id).slice(0, CHANNELS.length);
      const m = w.reduce((a,b)=>a+b,0) / w.length;
      return w.reduce((a,b)=>a+(b-m)**2,0);
    });
    const before = energies.reduce((a,b)=>a+b,0);
    const after = energies.reduce((a,b)=>a+b**(1-flatten),0);
    modes.forEach((id,i)=>gains.set(id, Math.sqrt(before/after/energies[i]!**flatten)));
  }
  return gains;
}

const order: Record<Region, number> = { anterior: 0, central: 1, posterior: 2 };
// The first sensorimotor eigenmode is a left-right contrast. The second
// has the stronger midline central loading. The polarities here follow the
// stored signs of these three templates.
const paths: Record<Region, GeneratorId> = {
  anterior: 'delta', central: 'isf_sensorimotor_m1', posterior: 'isf_posterior',
};

/** A presampled history on both sides avoids wrapping or inserting zeros.
 * Forward and reverse fields are independent, with a shared clock per path. */
export function delayedDrive(forward: Float64Array, reverse: Float64Array, region: Region,
                             step: number, share: number): Float64Array {
  if (forward.length !== reverse.length || !Number.isSafeInteger(step) || step < 0 ||
      forward.length <= 2 * step || !(share >= 0 && share <= 1)) throw new RangeError('Invalid wave history');
  const out = new Float64Array(forward.length - 2*step);
  const a = Math.sqrt(share), b = Math.sqrt(1-share);
  const f = (2-order[region])*step, r = order[region]*step;
  for (let i=0; i<out.length; i++) out[i] = a*forward[i+f]! + b*reverse[i+r]!;
  return out;
}

export function travelingDrives(recipe: TravelingRecipe, seed: number, n: number, fs: number) {
  checkTraveling(recipe);
  const gains = modeGains(recipe.flatten);
  const step = Math.round(fs*recipe.stepSeconds);
  const wave = (name: string) => synthesizeOscillation(
    Rng.substream(seed,'n3/traveling/'+name), n+2*step, {
      bandLo:recipe.waveLoHz, bandHi:recipe.waveHiHz, rmsUv:1,
      envelopeDepth:DEFAULT_ENVELOPE_DEPTH, envelopeRateHz:DEFAULT_ENVELOPE_RATE_HZ,
    },fs);
  const forward = recipe.waveShare ? wave('forward') : undefined;
  const reverse = recipe.waveShare ? wave('reverse') : undefined;
  const sigmaGain = recipe.sigmaMix ? synthesizeStochasticEnvelope(
    Rng.substream(seed,'n3/traveling/sigma'),n,recipe.sigmaDepth,scalarValue('background_envelope_rate'),fs,
  ) : undefined;
  const sections = bandpassSections(recipe.sigmaLoHz,recipe.sigmaHiHz,fs,recipe.sigmaOrder);
  return {
    // Modulate the background sigma residual separately from injected spindles.
    // Return a correction to add to the gain-modulated broadband background.
    sigma(background: Float64Array, regional: Float64Array): Float64Array | undefined {
      if (!sigmaGain) return undefined;
      const residual = background.slice();
      filtfilt(residual, sections);
      for (let i=0;i<n;i++) {
        residual[i] = residual[i]! * recipe.sigmaMix * (sigmaGain[i]! - regional[i]!);
      }
      return residual;
    },
    scale(x: Float64Array, id: GeneratorId) {
      const gain = gains.get(id);
      if (gain === undefined) throw new Error('Unexpected spatial mode');
      if (gain !== 1) for(let i=0;i<n;i++) x[i] = x[i]!*gain;
    },
    propagate(x: Float64Array, id: GeneratorId, region: Region) {
      if (!forward || !reverse || id !== paths[region]) return;
      const shared = delayedDrive(forward,reverse,region,step,recipe.forwardShare);
      const rms = Math.sqrt(x.reduce((v,a)=>v+a*a,0)/n);
      normalizeRms(shared,rms,n);
      const a = Math.sqrt(1-recipe.waveShare), b = Math.sqrt(recipe.waveShare);
      for(let i=0;i<n;i++) x[i] = a*x[i]! + b*shared[i]!;
      normalizeRms(x,rms,n);
    },
  };
}
