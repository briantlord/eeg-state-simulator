/** Training-only linear bases and evaluation counterfactuals. Named exports
 * are generated through the CLI independently and checked against this path. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { composeState } from '../../src/core/generators/compose.ts';
import { REGIONAL_MODEL } from '../../src/core/generators/regionalModel.ts';
import { TRAVELING_MODEL } from '../../src/core/generators/travelingModel.ts';
import type { AdaptiveCandidate } from '../../src/core/generators/adaptiveModel.ts';
import { N3_MODEL } from '../../src/core/generators/slowWaveModel.ts';
import { resolveSpectrum } from '../../src/core/spectrum.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { scalarValue } from '../../src/core/registry.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import plan from '../fixtures/adaptive_fit_v7.json' with { type: 'json' };
import frozen from '../../data/models/adaptive_model_v7.json' with { type: 'json' };

const seed = Number(process.argv[2]);
const folder = process.argv[3]!;
const {partition, variants} = JSON.parse(readFileSync(process.argv[4]!,'utf8'));
assert(['train','evaluation','nights'].includes(partition));
let participantSeed;
if (partition === 'nights') {
  const i = plan.nights.findIndex(pair=>pair.includes(seed));
  assert(i >= 0);
  participantSeed = plan.participants[i]!;
  assert.deepEqual(variants[1],{...frozen,sigmaGain:1});
} else assert(plan[partition as 'train'|'evaluation'].includes(seed));
if(partition !== 'train') {
  assert.equal(frozen.stage,'frozen');
  assert.deepEqual(variants[0],frozen);
}
const fs = scalarValue('fs'), n = plan.seconds*fs;
mkdirSync(folder,{recursive:true});
const hashes = [];
let first;
for (const [i,v] of (variants as AdaptiveCandidate[]).entries()) {
  const run = composeState(seed,'n3',n,fs,releasedOptions({
    ...(participantSeed === undefined ? {} : {participantSeed}),
    spectralOverride:resolveSpectrum('n3','hmc-v3')!,slowWaveOverride:N3_MODEL,
    regionalOverride:REGIONAL_MODEL,travelingOverride:TRAVELING_MODEL,adaptiveOverride:v,
  }));
  if (participantSeed === undefined || i === 1) assert.equal(run.truth.adaptiveModel?.sigmaGain,v.sigmaGain ?? 1);
  else assert.equal(run.truth.regionalModel?.participantSeed,participantSeed);
  if (first) {
    assert.deepEqual(run.truth.regionalModel,first.truth.regionalModel);
    assert.deepEqual(run.events,first.events);
    assert.deepEqual(run.respirationBelt,first.respirationBelt);
    assert.deepEqual(run.respirationPhase,first.respirationPhase);
    assert.deepEqual(run.ecg,first.ecg);
    assert.equal(run.truth.graphoelementGain,first.truth.graphoelementGain);
  } else first=run;
  const bytes = Buffer.concat(run.channels.map(x=>Buffer.from(x.buffer,x.byteOffset,x.byteLength)));
  writeFileSync(join(folder,i+'.f64'),bytes);
  hashes.push(createHash('sha256').update(bytes).digest('hex'));
}
writeFileSync(join(folder,'meta.json'),JSON.stringify({seed,participantSeed,fs,n,channels:ALL_CHANNELS,hashes,partition})+'\n');
