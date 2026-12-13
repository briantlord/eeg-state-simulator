import {test} from 'node:test';
import assert from 'node:assert/strict';
import {INDIVIDUAL_MODEL, individualTruth, validateIndividualTruth, sigmaGains} from '../src/core/generators/individualModel.ts';
import {composeState} from '../src/core/generators/compose.ts';
import {adaptContinuous} from '../src/core/generators/adaptiveModel.ts';
import {ALL_CHANNELS, CHANNELS} from '../src/core/generators/projection.ts';
import {releasedOptions} from '../src/core/release.ts';
import v7 from '../prep/fixtures/adaptive_model_v7.json' with {type:'json'};

const fs=256, n=fs*30, seed=78933;
const person=individualTruth(INDIVIDUAL_MODEL,0);
const old=releasedOptions({spectralModel:'adaptive-v7',participantSeed:0});
const current=releasedOptions({spectralModel:'individual-v8',participantSeed:0});

test('individual v8 separates two profile gains from realization and prototype',()=>{
  assert.ok(validateIndividualTruth(person,0));
  assert.ok(!validateIndividualTruth(person,1));
  assert.ok(!validateIndividualTruth({...person,posteriorGain:1},0));
  assert.ok(!validateIndividualTruth({...person,recipe:{...person.recipe,extra:0}},0));
  const neutral=individualTruth(INDIVIDUAL_MODEL);
  assert.equal(neutral.frontalGain,Math.exp(INDIVIDUAL_MODEL.frontalOffset));
  assert.equal(neutral.posteriorGain,Math.exp(INDIVIDUAL_MODEL.posteriorOffset));
  assert.notDeepEqual(person,neutral);
  assert.throws(()=>individualTruth({...INDIVIDUAL_MODEL,sharedSpread:-1}));
  assert.throws(()=>individualTruth(INDIVIDUAL_MODEL,-1));
  assert.throws(()=>composeState(seed,'n3',n,fs,{...current,individualOverride:INDIVIDUAL_MODEL}));
});

test('interpolation reaches the two poles and treats the vertex and mastoids equally',()=>{
  const g=sigmaGains({...person,frontalGain:2,posteriorGain:1});
  for(const [k,v] of [['Fp1',2],['Fp2',2],['Cz',1.5],['O1',1],['O2',1],['A1',1.5],['A2',1.5]] as const){
    assert.equal(g[ALL_CHANNELS.indexOf(k)],v);
  }
  assert.ok(g.every(x=>x>=1 && x<=2));
});

test('a common voltage cannot become a regional gradient, and only sigma is modulated',()=>{
  const r={...v7,recipe:{...v7.recipe,waveUv:0}};
  const energy=(hz:number,common=false)=>{
    const x=ALL_CHANNELS.map((_,c)=>Float64Array.from({length:n},(_,i)=>
      (common||c===0?1:0)*Math.sin(i*2*Math.PI*hz/fs)));
    const y=x.map(v=>v.slice());
    adaptContinuous(x,seed,fs,1,r,1,sigmaGains(person));
    adaptContinuous(y,seed,fs,1,r);
    return x.slice(0,CHANNELS.length).reduce((a,v,c)=>a+v.slice(3*fs,-3*fs)
      .reduce((b,t,i)=>b+(t-y[c]![i+3*fs]!)**2,0),0);
  };
  assert.ok(energy(13,true)<1e-15);
  assert.ok(energy(13)>10000*Math.max(energy(1),energy(35)));
  const x=ALL_CHANNELS.map(()=>new Float64Array(n));
  assert.throws(()=>adaptContinuous(x,seed,fs,1,r,1,[1]));
  assert.throws(()=>adaptContinuous(x,seed,fs,2,r,1,sigmaGains(person)));
});

test('only N3 changes and events and physiology remain paired',()=>{
  for(const state of ['n3','n1','n2','rem','wake_ec','wake_eo'] as const){
    const a=composeState(seed,state,n,fs,old),b=composeState(seed,state,n,fs,current);
    for(const key of ['events','respirationBelt','respirationPhase','ecg'] as const) assert.deepEqual(a[key],b[key]);
    assert.deepEqual(a.truth.regionalModel,b.truth.regionalModel);
    if(state==='n3'){
      assert.deepEqual(b.truth.individualModel,person);
      assert.equal(b.truth.adaptiveModel!.sigmaGain,1);
      assert.notDeepEqual(a.channels,b.channels);
      const c=composeState(seed+1,state,n,fs,current);
      assert.deepEqual(b.truth.individualModel,c.truth.individualModel);
      assert.notDeepEqual(b.channels,c.channels);
    }else{
      assert.equal(b.truth.individualModel,undefined);
      assert.deepEqual(a.channels,b.channels);
    }
  }
});
