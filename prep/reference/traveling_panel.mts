/** Direct core controls for traveling wave fitting and matched-power ablations only.
 * Release evaluations independently pass through the ordinary CLI and reader.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { composeState } from '../../src/core/generators/compose.ts';
import { REGIONAL_MODEL } from '../../src/core/generators/regionalModel.ts';
import type { TravelingRecipe } from '../../src/core/generators/travelingModel.ts';
import { N3_MODEL } from '../../src/core/generators/slowWaveModel.ts';
import { resolveSpectrum } from '../../src/core/spectrum.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { scalarValue } from '../../src/core/registry.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import plan from '../fixtures/traveling_fit_v6.json' with { type: 'json' };
import frozen from '../../data/models/traveling_model_v6.json' with { type: 'json' };

const seed = Number(process.argv[2]);
const directory = process.argv[3]!;
const input = JSON.parse(readFileSync(process.argv[4]!, 'utf8'));
const training = input.partition === 'train';
assert(training || input.partition === 'evaluation');
assert((training ? plan.train : plan.evaluation).includes(seed));
assert(training || frozen.stage === 'frozen');
const fs = scalarValue('fs');
const n = plan.seconds*fs;
const common = {spectralModel:'regional-v5' as const};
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
for(const [index, recipe] of (input.recipes as TravelingRecipe[]).entries()){
  const variant = composeState(seed,'n3',n,fs,releasedOptions({
    spectralOverride:resolveSpectrum('n3','hmc-v3')!,slowWaveOverride:N3_MODEL,regionalOverride:REGIONAL_MODEL,travelingOverride:recipe,
  }));
  assert.deepEqual(variant.events,original.events);
  assert.deepEqual(variant.respirationPhase,original.respirationPhase);
  assert.deepEqual(variant.respirationBelt,original.respirationBelt);
  assert.deepEqual(variant.ecg,original.ecg);
  assert.equal(variant.truth.graphoelementGain,original.truth.graphoelementGain);
  const hash=write(String(index),variant.channels);
  if(!recipe.flatten && !recipe.sigmaMix && !recipe.waveShare) assert.equal(hash,reference);
  hashes.push(hash);
}
writeFileSync(join(directory,'meta.json'),JSON.stringify({
  seed,fs,n,channels:ALL_CHANNELS,reference,eventHash,hashes,
  partition:input.partition,recipes:input.recipes,
})+'\n');
