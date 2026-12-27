/** Direct core controls for regional fitting and matched-power ablations only.
 * Release evaluations independently pass through the ordinary CLI and reader.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { composeState } from '../../src/core/generators/compose.ts';
import { type RegionalRecipe, backgroundRegions, localRegions } from '../../src/core/generators/regionalModel.ts';
import { N3_MODEL } from '../../src/core/generators/slowWaveModel.ts';
import { resolveSpectrum } from '../../src/core/spectrum.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { scalarValue } from '../../src/core/registry.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import plan from '../fixtures/regional_fit_v5.json' with { type: 'json' };
import frozen from '../../data/models/regional_model_v5.json' with { type: 'json' };

const seed = Number(process.argv[2]);
const directory = process.argv[3]!;
const input = JSON.parse(readFileSync(process.argv[4]!, 'utf8'));
const training = input.partition === 'train';
assert(training || input.partition === 'evaluation');
assert((training ? plan.trainSeeds : plan.evalSeeds).includes(seed));
assert(training || frozen.stage === 'frozen');
const fs = scalarValue('fs');
const n = (training ? plan.trainSeconds : plan.evalSeconds)*fs;
const common = {spectralModel:'hmc-v4' as const};
const original = composeState(seed,'n3',n,fs,releasedOptions(common));
const muted = composeState(seed,'n3',n,fs,releasedOptions({...common,suppressGraphoelements:true}));
const events = original.channels.map((v,c) => v.map((x,i) => x - muted.channels[c]![i]!));
const write = (name:string, data:Float64Array[]) => {
  const bytes = Buffer.concat(data.map(x=>Buffer.from(x.buffer,x.byteOffset,x.byteLength)));
  writeFileSync(join(directory,name+'.f64'),bytes);
  return createHash('sha256').update(bytes).digest('hex');
};
mkdirSync(directory,{recursive:true});
assert.deepEqual(original.events,muted.events);
const reference = write('base', original.channels);
const eventHash = write('events',events);
const hashes = [];
for(const [index, recipe] of (input.recipes as RegionalRecipe[]).entries()){
  const variant = composeState(seed,'n3',n,fs,releasedOptions({
    spectralOverride:resolveSpectrum('n3','hmc-v3')!,slowWaveOverride:N3_MODEL,regionalOverride:recipe,
  }));
  assert.deepEqual(variant.events,original.events);
  assert.deepEqual(variant.respirationPhase,original.respirationPhase);
  assert.deepEqual(variant.respirationBelt,original.respirationBelt);
  assert.deepEqual(variant.ecg,original.ecg);
  assert.equal(variant.truth.graphoelementGain,original.truth.graphoelementGain);
  const hash=write(String(index),variant.channels);
  if(recipe.regionalShare===0 && recipe.centralShare===0 && recipe.posteriorShare===0 &&
     recipe.slowScale===1 && recipe.broadbandShare===0) assert.equal(hash,reference);
  hashes.push(hash);
}
writeFileSync(join(directory,'meta.json'),JSON.stringify({
  seed,fs,n,channels:ALL_CHANNELS,reference,eventHash,hashes,backgroundRegions,localRegions,
  partition:input.partition,recipes:input.recipes,
})+'\n');
