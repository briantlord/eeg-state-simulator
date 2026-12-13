/** Fixed development-derived transforms of ongoing activity. The two corrections
 * act on the same input, so an arbitrary order of matrix products cannot affect
 * overlapping transition bands. Events, artifacts and auxiliary channels bypass. */
import frozen from '../../../prep/fixtures/adaptive_model_v7.json' with { type: 'json' };
import { Rng } from '../rng/xoshiro128pp.ts';
import { bandpassSections, filtfilt } from '../dsp/biquad.ts';
import { synthesizeOscillation, DEFAULT_ENVELOPE_DEPTH, DEFAULT_ENVELOPE_RATE_HZ } from './oscillations.ts';
import { ALL_CHANNELS, CHANNELS } from './projection.ts';
import { TRAVELING_MODEL as v6, delayedDrive } from './travelingModel.ts';

export type AdaptiveRecipe = Readonly<typeof frozen.recipe>;
export type AdaptiveTruth = { readonly recipe: AdaptiveRecipe; readonly sigmaGain: number };
export type AdaptiveCandidate = {
  recipe: AdaptiveRecipe;
  matrices: typeof frozen.matrices;
  direction?: 'forward' | 'reverse' | 'synchronous';
  sigmaGain?: number;
};
export const ADAPTIVE_MODEL = Object.freeze(frozen.recipe);
if (frozen.id !== 'adaptive-v7' || frozen.stage !== 'frozen') throw new Error('Expected frozen adaptive-v7 recipe');

function check({recipe, matrices, direction, sigmaGain}: AdaptiveCandidate) {
  const valid = (m: number[][], n: number, width: number) =>
    m.length === n && m.every(row => row.length === width && row.every(Number.isFinite));
  const n = CHANNELS.length;
  if (!valid(matrices.delta,n,n) || !valid(matrices.sigma,n,n) ||
      !valid(matrices.paths,regions.length,ALL_CHANNELS.length) ||
      !Object.keys(ADAPTIVE_MODEL).every(k=>Number.isFinite(recipe[k as keyof AdaptiveRecipe])) ||
      Object.keys(recipe).length !== Object.keys(ADAPTIVE_MODEL).length ||
      !(recipe.forwardShare >= 0 && recipe.forwardShare <= 1 &&
        recipe.deltaLoHz > 0 && recipe.deltaHiHz > recipe.deltaLoHz && recipe.deltaHiHz < v6.sigmaLoHz &&
        recipe.waveUv >= 0 && recipe.sigmaSpread >= 0 && recipe.sigmaSpread <= 1 &&
        recipe.deltaBlend >= 0 && recipe.sigmaBlend >= 0) ||
      (sigmaGain !== undefined && !(Number.isFinite(sigmaGain) && sigmaGain > 0)) ||
      (direction !== undefined && !['forward','reverse','synchronous'].includes(direction))) {
    throw new RangeError('Invalid adaptive N3 candidate');
  }
}
const regions = ['anterior','central','posterior'] as const;
check(frozen);

export function adaptiveTruth(recipe: AdaptiveRecipe, participantSeed?: number): AdaptiveTruth {
  const z = participantSeed === undefined ? 0 :
    2 * Math.tanh(Rng.substream(participantSeed,'participant/n3/sigma').normal()/2);
  return { recipe, sigmaGain: Math.exp(recipe.sigmaSpread*z) };
}

export function validateAdaptiveTruth(value: unknown, participantSeed?: number): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const {recipe, sigmaGain} = value as AdaptiveTruth;
  return Object.keys(value).length === 2 && sigmaGain === adaptiveTruth(ADAPTIVE_MODEL,participantSeed).sigmaGain &&
    !!recipe && typeof recipe === 'object' && !Array.isArray(recipe) &&
    Object.keys(recipe).length === Object.keys(ADAPTIVE_MODEL).length &&
    Object.entries(ADAPTIVE_MODEL).every(([k,v]) => recipe[k as keyof AdaptiveRecipe] === v);
}

export function adaptContinuous(out: Float64Array[], seed: number, fs: number, sigmaGain: number,
                                candidate: AdaptiveCandidate = frozen, sourceGain=1,
                                gains?: readonly number[]) {
  const {recipe:r, matrices, direction='forward'} = candidate;
  if (candidate !== frozen) check(candidate);
  if (!(sigmaGain > 0 && Number.isFinite(sigmaGain)) ||
      (candidate.sigmaGain !== undefined && candidate.sigmaGain !== sigmaGain)) {
    throw new RangeError('Invalid or mismatched adaptive sigma gain');
  }
  if (gains && (sigmaGain !== 1 || gains.length !== ALL_CHANNELS.length ||
      !gains.every(g=>g>0 && Number.isFinite(g)))) throw new RangeError('Invalid regional sigma gains');
  const n = out[0]!.length;
  const band = (lo:number,hi:number) => {
    const sections = bandpassSections(lo,hi,fs,v6.sigmaOrder);
    return out.map(x=>{ const y=x.slice(); filtfilt(y,sections); return y });
  };
  const delta = r.deltaBlend ? band(r.deltaLoHz,r.deltaHiHz) : undefined;
  const sigma = r.sigmaBlend || sigmaGain !== 1 || gains ? band(v6.sigmaLoHz,v6.sigmaHiHz) : undefined;
  function add(y:Float64Array,x:Float64Array,w:number) {
    if (w !== 0) for(let i=0;i<n;i++) y[i] = y[i]! + x[i]!*w;
  }
  // Apply regional gains to scalp-referenced signals. Scaling unreferenced
  // voltages would turn an arbitrary common offset into a spatial gradient.
  const common = gains && sigma ? new Float64Array(n) : undefined;
  if (common && sigma) for (let c=0;c<CHANNELS.length;c++) add(common,sigma[c]!,1/CHANNELS.length);
  for (const [c,y] of out.entries()) {
    const scale = gains?.[c] ?? sigmaGain;
    if (sigma) add(y,sigma[c]!,scale-1);
    if (common) add(y,common,1-scale);
    if (c >= CHANNELS.length) continue;
    for (let j=0;j<CHANNELS.length;j++) {
      if (delta) add(y,delta[j]!,r.deltaBlend*matrices.delta[c]![j]!);
      if (sigma) add(y,sigma[j]!,scale*r.sigmaBlend*matrices.sigma[c]![j]!);
    }
  }
  if (!r.waveUv || !sourceGain) return;
  const step = Math.round(fs*v6.stepSeconds);
  const wave = (name:string) => synthesizeOscillation(
    Rng.substream(seed,'n3/adaptive/'+name), n+2*step, {
      bandLo:v6.waveLoHz, bandHi:v6.waveHiHz, rmsUv:r.waveUv,
      envelopeDepth:DEFAULT_ENVELOPE_DEPTH, envelopeRateHz:DEFAULT_ENVELOPE_RATE_HZ,
    },fs);
  const f = wave('forward'), b = wave('reverse');
  for (const [k,row] of matrices.paths.entries()) {
    const region = direction === 'synchronous' ? 'central' :
      regions[direction === 'reverse' ? regions.length-1-k : k]!;
    const signal = delayedDrive(f,b,region,step,r.forwardShare);
    for (const [c,w] of row.entries()) add(out[c]!,signal,w*sourceGain);
  }
}
