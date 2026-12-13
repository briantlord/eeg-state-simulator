/** Regional N3 source gains. All free coefficients come from regional_n3_v5.
 * The regional templates are existing, signed fsaverage modes. Their slow
 * carriers are independent of the additive infra-slow sources using the same anatomy.
 */
import frozen from '../../../prep/fixtures/regional_model_v5.json' with { type: 'json' };
import { Rng } from '../rng/xoshiro128pp.ts';
import { assertSeed } from '../validation.ts';
import { synthesizeStochasticEnvelope } from './oscillations.ts';
import { slowEnvelope, N3_MODEL } from './slowWaveModel.ts';
import { ALL_CHANNELS, CHANNELS, modesOf, weightsFor, type GeneratorId } from './projection.ts';

export interface RegionalRecipe {
  readonly regionalShare: number;
  readonly centralShare: number;
  readonly posteriorShare: number;
  readonly broadbandShare: number;
  readonly slowScale: number;
  readonly amplitudeSpread: number;
  readonly regionalSpread: number;
}

const REGIONS = ['anterior', 'central', 'posterior'] as const;
export type Region = typeof REGIONS[number];
type Traits = Readonly<Record<Region | 'global', number>>;
export interface RegionalTruth {
  readonly recipe: RegionalRecipe;
  readonly participantSeed: number | null;
  readonly traits: Traits;
}

export const REGIONAL_MODEL: RegionalRecipe = Object.freeze(frozen.recipe);

function checkRecipe(r: RegionalRecipe): void {
  if (Object.keys(r).length !== Object.keys(REGIONAL_MODEL).length ||
      ![r.regionalShare, r.centralShare, r.posteriorShare, r.broadbandShare,
        r.amplitudeSpread, r.regionalSpread].every(v => Number.isFinite(v) && v >= 0 && v <= 1) ||
      !(Number.isFinite(r.slowScale) && r.slowScale > 0 && r.slowScale <= 1) ||
      r.centralShare + r.posteriorShare > 1) {
    throw new RangeError('Invalid regional N3 recipe');
  }
}

export function regionalTruth(recipe: RegionalRecipe, participantSeed?: number): RegionalTruth {
  checkRecipe(recipe);
  if (participantSeed !== undefined) assertSeed(participantSeed);
  const draw = (name: string) => participantSeed === undefined ? 0 :
    2 * Math.tanh(Rng.substream(participantSeed, 'participant/n3/' + name).normal() / 2);
  const offsets = REGIONS.map(label => recipe.regionalSpread * draw(label));
  const avg = offsets.reduce((a, b) => a + b, 0) / offsets.length;
  const traits = {
    global: Math.exp(recipe.amplitudeSpread * draw('global')),
    anterior: Math.exp(offsets[0]! - avg), central: Math.exp(offsets[1]! - avg),
    posterior: Math.exp(offsets[2]! - avg),
  };
  return { recipe, participantSeed: participantSeed ?? null, traits };
}

function sameFields(a: unknown, b: object): boolean {
  return !!a && typeof a === 'object' && !Array.isArray(a) &&
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(b).every(([k,v]) => (a as Record<string,unknown>)[k] === v);
}

/** Reject mislabeled realisations and coefficients, even when repeated consistently. */
export function validateRegionalTruth(value: unknown, participantSeed?: number): boolean {
  if (!value || typeof value !== 'object') return false;
  const r = value as RegionalTruth;
  const expected = regionalTruth(REGIONAL_MODEL, participantSeed);
  return Object.keys(r).length === Object.keys(expected).length &&
    r.participantSeed === expected.participantSeed && sameFields(r.recipe, expected.recipe) &&
    sameFields(r.traits, expected.traits);
}

const patches = {anterior: 'delta', central: 'isf_sensorimotor', posterior: 'isf_posterior'} as const;
function centered(id: GeneratorId) {
  const w = weightsFor(id);
  const avg = w.slice(0, CHANNELS.length).reduce((a,b) => a+b, 0) / CHANNELS.length;
  return w.map(v => v-avg);
}
function dot(a: number[], b: number[]) {
  let v = 0;
  for (let c = 0; c < CHANNELS.length; c++) v += a[c]! * b[c]!;
  return v;
}
const templates = REGIONS.map(region => {
  const modes = modesOf(patches[region]);
  const weights = modes.map(centered);
  const energy = weights.reduce((a,w) => a+dot(w,w), 0);
  if (!(energy > 0)) throw new Error('Missing spatial variance in regional template');
  return {region, modes, weights, energy};
});

// For an existing cortical mode, choose the atlas family with greatest
// normalized squared overlap. For a local residual use the family having
// the highest normalized loading at that electrode. Never draw a carrier per lead here.
function strongest(scores: number[]): Region {
  return REGIONS[scores.indexOf(Math.max(...scores))]!;
}
export const backgroundRegions = modesOf('background').map(id => {
  const w = centered(id);
  return strongest(templates.map(t => t.weights.reduce((a,x) => a + dot(x,w)**2, 0) / t.energy));
});
export const localRegions = ALL_CHANNELS.map((_, c) => strongest(templates.map(t =>
  t.weights.reduce((a,w) => a + w[c]! ** 2, 0) / t.energy)));

/** Scale each family to its assigned fraction of the original CAR trace
 * under unit-variance, uncorrelated source drives. The actual mixed power
 * is measured separately, since finite recordings carry cross terms. */
export function deltaModes(recipe: RegionalRecipe) {
  const { centralShare, posteriorShare } = recipe;
  const shares = [1 - (centralShare + posteriorShare), centralShare, posteriorShare];
  return templates.flatMap(({region, modes, energy}, j) => {
    const scale = Math.sqrt(shares[j]! * templates[0]!.energy / energy);
    if (!scale) return [];
    return modes.map((gen,k) => ({ gen, region, scale, k }));
  });
}

function blend(common: Float64Array, independent: Float64Array, share: number) {
  const a = Math.sqrt(1 - share), b = Math.sqrt(share);
  return common.map((v,i) => Math.exp(a*Math.log(v) + b*Math.log(independent[i]!)));
}

export function regionalDrives(truth: RegionalTruth, seed: number, fs: number, common: Float64Array) {
  const {recipe, traits} = truth;
  const gains = {} as Record<Region, Float64Array>;
  for (const region of REGIONS) {
    gains[region] = recipe.regionalShare === 0 ? common : blend(common,
      slowEnvelope(seed, common.length, fs, N3_MODEL, 'n3/region/slow/' + region), recipe.regionalShare);
  }
  return {
    slow(signal: Float64Array, region: Region): void {
      const gain = gains[region];
      const amplitude = recipe.slowScale * traits.global * traits[region];
      if (gain === common && amplitude === 1) {
        for (let i = 0; i < signal.length; i++) signal[i] = signal[i]! * common[i]!;
        return;
      }
      // Match the original modulated drive's whole-record sum of squares.
      // Never use a scoring cutoff, epoch label or event realization.
      let oldEnergy = 0, newEnergy = 0;
      for (let i = 0; i < signal.length; i++) {
        const x = signal[i]!;
        oldEnergy += (x * common[i]!) ** 2;
        const y = x * gain[i]!;
        newEnergy += y*y;
        signal[i] = y;
      }
      const ratio = amplitude * (newEnergy > 0 ? Math.sqrt(oldEnergy/newEnergy) : 1);
      for (let i = 0; i < signal.length; i++) signal[i] = signal[i]! * ratio;
    },
    broadband(global: Float64Array, depth: number, rate: number) {
      if (recipe.broadbandShare === 0 || depth === 0) return undefined;
      if (!(depth >= 0 && depth < 1)) throw new RangeError('Regional broadband depth must be in [0,1)');
      const fields = {} as Record<Region, Float64Array>;
      for (const region of REGIONS) {
        const local = synthesizeStochasticEnvelope(Rng.substream(seed, 'n3/region/broad/' + region),
          global.length, depth, rate, fs);
        const gain = blend(global, local, recipe.broadbandShare);
        const rms = Math.sqrt(gain.reduce((s,v) => s+v*v,0)/gain.length);
        fields[region] = gain.map(v => v/rms);
      }
      return fields;
    },
  };
}
