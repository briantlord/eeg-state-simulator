/** Correlated frontal and posterior sigma traits for the N3 continuous field.
 * Both log-amplitudes carry the same shared draw and opposite regional effects.
 * The v7 scalar is held at unity. No participant means the calibrated intercepts.
 */
import frozen from '../../../prep/fixtures/individual_model_v8.json' with { type: 'json' };
import { Rng } from '../rng/xoshiro128pp.ts';
import { assertSeed } from '../validation.ts';
import { ALL_CHANNELS, CHANNELS, apPosition } from './projection.ts';

export type IndividualRecipe = Readonly<typeof frozen.recipe>;
export type IndividualTruth = {
  readonly recipe: IndividualRecipe;
  readonly frontalGain: number;
  readonly posteriorGain: number;
};
export const INDIVIDUAL_MODEL = Object.freeze(frozen.recipe);
if (frozen.id !== 'individual-v8' || frozen.stage !== 'frozen') throw new Error('Expected frozen individual-v8 recipe');

function check(r: IndividualRecipe) {
  if (Object.keys(r).length !== Object.keys(INDIVIDUAL_MODEL).length ||
      !Object.keys(INDIVIDUAL_MODEL).every(k=>Number.isFinite(r[k as keyof IndividualRecipe])) ||
      ![r.frontalOffset,r.posteriorOffset].every(x=>Math.abs(x)<=1) ||
      ![r.sharedSpread,r.frontalSpread,r.posteriorSpread].every(x=>x>=0 && x<=1)) {
    throw new RangeError('Invalid individual N3 recipe');
  }
}
check(INDIVIDUAL_MODEL);

export function individualTruth(recipe: IndividualRecipe, participantSeed?: number): IndividualTruth {
  if (recipe !== INDIVIDUAL_MODEL) check(recipe);
  if (participantSeed !== undefined) assertSeed(participantSeed);
  const draw = (name:string) => participantSeed === undefined ? 0 :
    2 * Math.tanh(Rng.substream(participantSeed,'participant/n3/'+name).normal()/2);
  const shared = recipe.sharedSpread * draw('sigma'), contrast = draw('sigma-contrast');
  return {
    recipe,
    frontalGain: Math.exp(recipe.frontalOffset + shared + recipe.frontalSpread*contrast),
    posteriorGain: Math.exp(recipe.posteriorOffset + shared - recipe.posteriorSpread*contrast),
  };
}

export function validateIndividualTruth(value: unknown, participantSeed?: number): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const {recipe, frontalGain, posteriorGain} = value as IndividualTruth;
  const expected = individualTruth(INDIVIDUAL_MODEL, participantSeed);
  return Object.keys(value).length === Object.keys(expected).length &&
    frontalGain === expected.frontalGain && posteriorGain === expected.posteriorGain &&
    !!recipe && typeof recipe === 'object' && !Array.isArray(recipe) &&
    Object.keys(recipe).length === Object.keys(INDIVIDUAL_MODEL).length &&
    Object.entries(INDIVIDUAL_MODEL).every(([k,v])=>recipe[k as keyof IndividualRecipe] === v);
}

// Interpolate amplitudes on the montage axis, using the midpoint for mastoids.
// Linear gains also allow exact power reconstruction during development.
const position = ALL_CHANNELS.map((_,c)=>c<CHANNELS.length ? apPosition(c) : .5);
export function sigmaGains({frontalGain:f, posteriorGain:p}:IndividualTruth): number[] {
  return position.map(w=>p + w*(f-p));
}
