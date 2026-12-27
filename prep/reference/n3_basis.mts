/** Generate exact lead-space bases. Only continuous delta and isolated SO voltage
 * are linearized. Every timing, envelope or period choice is resynthesized. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { composeState } from '../../src/core/generators/compose.ts';
import { synthesizeGraphoelements } from '../../src/core/generators/graphoelements.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import type { SlowWaveModel } from '../../src/core/generators/slowWaveModel.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { resolveSpectrum } from '../../src/core/spectrum.ts';
import { scalarValue } from '../../src/core/registry.ts';

const plan = JSON.parse(readFileSync(new URL('../fixtures/n3_fit_v4.json', import.meta.url),'utf8'));
const seed = Number(process.argv[2]), output = process.argv[3];
if (!output || !plan.trainSeeds.includes(seed)) throw Error('Expected a training seed and destination');
const fs = scalarValue('fs'), n = plan.trainSeconds * fs;
const leads = [['F4','A1'],['C4','A1'],['O2','A1'],['C3','A2']] as const;
const spectrum = resolveSpectrum('n3','hmc-v3')!;
const base = {
  ratePerMin: plan.ratePerMin[1], amplitudeScale: 1, periodScale: 1, trainProbability: 0,
  envelopeDepth: 0, envelopeKnotS: plan.envelopes[0][1], deltaScale: 1,
};
function compose(recipe: SlowWaveModel, suppressGraphoelements: boolean) {
  return composeState(seed, 'n3', n, fs, releasedOptions({
    spectralOverride: spectrum, slowWaveOverride: recipe, suppressGraphoelements,
  }));
}
function derive(x: Float64Array[], gain=1) {
  return leads.map(([a,b]) => {
    const left=x[ALL_CHANNELS.indexOf(a)]!, right=x[ALL_CHANNELS.indexOf(b)]!;
    return left.map((v,i) => gain*(v - right[i]!));
  });
}
const ref = compose(base,false);
const synth = (model: SlowWaveModel) => derive(synthesizeGraphoelements(seed,'n3',n,fs,{
  slowModel:model,respirationPhase:ref.respirationPhase,respiratoryEventCoupling:true,
}).channels,ref.truth.graphoelementGain);
const basis: Float64Array[][] = [];
function append(first: Float64Array[], twice: Float64Array[]) {
  const signal=twice.map((a,c)=>a.map((v,i)=>v-first[c]![i]!));
  const rest=first.map((a,c)=>a.map((v,i)=>v-signal[c]![i]!));
  basis.push(rest,signal);
}
for(const [envelopeDepth,envelopeKnotS] of plan.envelopes){
  const continuous=(deltaScale:number)=>derive(compose({...base,envelopeDepth,envelopeKnotS,deltaScale},true).channels);
  append(continuous(1),continuous(2));
}
for(const ratePerMin of plan.ratePerMin) for(const periodScale of plan.periodScale)
  for(const trainProbability of plan.trainProbability){
    const m={...base,ratePerMin,periodScale,trainProbability};
    append(synth(m),synth({...m,amplitudeScale:2}));
  }

// Confirm an interior point with non-unit amplitudes against the complete generator.
const [envelopeDepth,envelopeKnotS]=plan.envelopes[1];
const check={...base,ratePerMin:plan.ratePerMin[0],periodScale:plan.periodScale[0],
  trainProbability:plan.trainProbability[1],deltaScale:plan.deltaScale.at(-1),
  amplitudeScale:plan.amplitudeScale.at(-1),envelopeDepth,envelopeKnotS};
const actual=derive(compose(check,false).channels);
const ev=2*plan.envelopes.length+2;
let error=0;
for(let c=0;c<actual.length;c++)for(let i=0;i<n;i++){
  const total=basis[2]![c]![i]!+check.deltaScale*basis[3]![c]![i]!+
    basis[ev]![c]![i]!+check.amplitudeScale*basis[ev+1]![c]![i]!;
  error=Math.max(error,Math.abs(total-actual[c]![i]!));
}
if(!(error<1e-9))throw Error('Nonlinear candidate basis error '+error);
mkdirSync(output,{recursive:true});
for(const [i,channels] of basis.entries()) {
  writeFileSync(join(output,i+'.f64'),Buffer.concat(channels.map(x=>Buffer.from(x.buffer,x.byteOffset,x.byteLength))));
}
writeFileSync(join(output,'basis.json'),JSON.stringify({seed,fs,n,error,count:basis.length}));
