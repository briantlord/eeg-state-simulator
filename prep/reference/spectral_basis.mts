/** Generate paired additive bases from the real projection and respiratory paths.
 * No spectral fitting or approximation of the generator happens here. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { composeState } from '../../src/core/generators/compose.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import { provisionalValue, scalarValue, type ParamKey } from '../../src/core/registry.ts';
import { releasedOptions } from '../../src/core/release.ts';
import type { SpectralRecipe } from '../../src/core/spectrum.ts';

const plan = JSON.parse(readFileSync(new URL('../fixtures/spectral_fit_v3.json',import.meta.url),'utf8'));
const [stateArg,seedRaw,out] = process.argv.slice(2);
const seed = Number(seedRaw);
if (!out || !stateArg || !plan.states.includes(stateArg) || !plan.fit_seeds.includes(seed)) {
  throw Error('Expected a planned sleep state, training seed and output directory');
}
const state = stateArg as 'n1'|'n2'|'n3'|'rem';
const fs = scalarValue('fs'), n = plan.fit_seconds * fs;
const names: string[] = plan.rhythms[state];
const shapes: string[] = plan.shape_by_state[state];
const leads = [['F4','A1'],['C4','A1'],['O2','A1'],['C3','A2']] as const;
function derive(channels: Float64Array[]) {
  return leads.map(([a,b]) => {
    const x = channels[ALL_CHANNELS.indexOf(a)]!, y = channels[ALL_CHANNELS.indexOf(b)]!;
    return x.map((v,i) => v-y[i]!);
  });
}
function recipe(shape: string, bg: number, amplitudes: number[]): SpectralRecipe {
  const parameters: number[] | null = plan.shapes[shape];
  const chi = parameters?.[0] ?? provisionalValue(('chi_'+state) as ParamKey);
  return {
    chi, k: parameters ? parameters[1]! ** chi : provisionalValue(('k_'+state) as ParamKey),
    fastKneeHz: parameters?.[2] ?? provisionalValue('background_fast_knee_n3'),
    fastFraction: parameters?.[3] ?? (state === 'n3' ? provisionalValue('background_fast_fraction_n3') : 0),
    backgroundScale: bg, rhythms: Object.fromEntries(names.map((name,i) => [name,amplitudes[i]!])),
  };
}
const draw = (spectralOverride?: SpectralRecipe) => derive(composeState(seed,state,n,fs,
    releasedOptions(spectralOverride ? {spectralOverride} : {})).channels);
const zeros = names.map(() => 0);
const fixed = draw(recipe('reference',0,zeros));
const subtract = (x:Float64Array[]) => x.map((row,c) => row.map((v,i) => v-fixed[c]![i]!));
const rhythms = names.map((_,j) => subtract(draw(recipe('reference',0,names.map((_,i) => +(i===j))))));
const baseline = draw();
const recipes:Record<string,SpectralRecipe> = {};
let error = 0;
mkdirSync(out,{recursive:true});
const save = (name:string,rows:Float64Array[]) => {
  if (rows.some(x => !x.every(Number.isFinite))) throw Error('Nonfinite basis');
  writeFileSync(join(out,name+'.f64'),Buffer.concat(rows.map(x => Buffer.from(x.buffer,x.byteOffset,x.byteLength))));
};
save('fixed',fixed);
rhythms.forEach((x,i) => save(names[i]!,x));
for (const shape of shapes) {
  const bg = subtract(draw(recipe(shape,1,zeros)));
  recipes[shape] = recipe(shape,1,names.map(() => 1));
  save(shape,bg);
  if (shape === 'reference') {
    for (let c=0;c<leads.length;c++) for (let i=0;i<n;i++) {
      let sum = fixed[c]![i]! + bg[c]![i]!;
      for (const rhythm of rhythms) sum += rhythm[c]![i]!;
      error = Math.max(error,Math.abs(sum-baseline[c]![i]!));
    }
  }
}
if (error > 1e-9) throw Error('Reference basis does not reproduce full generator: '+error);
writeFileSync(join(out,'basis.json'),JSON.stringify({state,seed,fs,n,names,shapes,recipes,error}));
