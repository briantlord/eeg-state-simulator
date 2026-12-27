/** Direct core runs for the training basis and counterfactuals only.
 * Compare the named CLI outputs to this path before interpreting a control. */
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {composeState} from '../../src/core/generators/compose.ts';
import {REGIONAL_MODEL} from '../../src/core/generators/regionalModel.ts';
import {TRAVELING_MODEL} from '../../src/core/generators/travelingModel.ts';
import type {IndividualRecipe} from '../../src/core/generators/individualModel.ts';
import {N3_MODEL} from '../../src/core/generators/slowWaveModel.ts';
import {resolveSpectrum} from '../../src/core/spectrum.ts';
import {releasedOptions} from '../../src/core/release.ts';
import {scalarValue} from '../../src/core/registry.ts';
import {ALL_CHANNELS} from '../../src/core/generators/projection.ts';
import plan from '../fixtures/individual_fit_v8.json' with {type:'json'};
import base from '../../data/models/adaptive_model_v7.json' with {type:'json'};
import frozen from '../../data/models/individual_model_v8.json' with {type:'json'};

const seed=Number(process.argv[2]), folder=process.argv[3]!;
const {partition, variants}=JSON.parse(readFileSync(process.argv[4]!,'utf8'));
const training = partition === 'train' || partition === 'verify';
assert(training || partition === 'direction' || partition === 'trait');
const pairs = training ? plan.trainNights : plan.nights;
const index = partition === 'direction' ? plan.evaluation.indexOf(seed) : pairs.findIndex(p=>p.includes(seed));
assert(index>=0);
const participantSeed=(training ? plan.trainParticipants : partition === 'direction' ? plan.profiles : plan.participants)[index]!;
if (!training) {
  assert.equal(frozen.stage,'frozen');
  assert.deepEqual(variants[0],{recipe:frozen.recipe});
}
const fs=scalarValue('fs'), n=plan.seconds*fs;
mkdirSync(folder,{recursive:true});
const hashes=[];
let first;
type Variant = {recipe: IndividualRecipe; direction?: 'reverse'|'synchronous'|'off'};
for (const [i, v] of (variants as Variant[]).entries()) {
  const adaptiveOverride = v.direction === 'off' ? {...base,recipe:{...base.recipe,waveUv:0}} :
    v.direction ? {...base,direction:v.direction} : base;
  const run=composeState(seed,'n3',n,fs,releasedOptions({
    participantSeed,spectralOverride:resolveSpectrum('n3','hmc-v3')!,slowWaveOverride:N3_MODEL,
    regionalOverride:REGIONAL_MODEL,travelingOverride:TRAVELING_MODEL,adaptiveOverride,individualOverride:v.recipe,
  }));
  assert.equal(run.truth.adaptiveModel?.sigmaGain,1);
  assert.deepEqual(run.truth.individualModel?.recipe,v.recipe);
  if(first){
    assert.deepEqual(run.events,first.events);
    assert.deepEqual(run.respirationPhase,first.respirationPhase);
    assert.deepEqual(run.respirationBelt,first.respirationBelt);
    assert.deepEqual(run.ecg,first.ecg);
    assert.deepEqual(run.truth.regionalModel,first.truth.regionalModel);
    assert.equal(run.truth.graphoelementGain,first.truth.graphoelementGain);
  }else first=run;
  const bytes=Buffer.concat(run.channels.map(x=>Buffer.from(x.buffer,x.byteOffset,x.byteLength)));
  writeFileSync(join(folder,i+'.f64'),bytes);
  hashes.push(createHash('sha256').update(bytes).digest('hex'));
}
writeFileSync(join(folder,'meta.json'),JSON.stringify({seed,participantSeed,fs,n,channels:ALL_CHANNELS,hashes,partition})+'\n');
