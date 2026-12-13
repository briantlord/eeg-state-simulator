import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeState } from '../src/core/generators/compose.ts';
import { adaptContinuous, adaptiveTruth, validateAdaptiveTruth, ADAPTIVE_MODEL } from '../src/core/generators/adaptiveModel.ts';
import { ALL_CHANNELS, CHANNELS } from '../src/core/generators/projection.ts';
import { releasedOptions } from '../src/core/release.ts';
import model from '../prep/fixtures/adaptive_model_v7.json' with {type:'json'};

const fs=256, n=fs*30, seed=77801;
const silent=()=>ALL_CHANNELS.map(()=>new Float64Array(n));
const at=(f:number)=>silent().map((x,c)=>x.map((_,i)=>Math.sin(i*2*Math.PI*f/fs)*Number(c===0)));
const energy=(x:Float64Array[])=>x.reduce((s,v)=>s+v.slice(3*fs,-3*fs).reduce((a,b)=>a+b*b,0),0);
const minus=(a:Float64Array[],b:Float64Array[])=>a.map((v,c)=>v.map((x,i)=>x-b[c]![i]!));

test('v7 sigma is stable per participant, exact on the prototype and checked by replay',()=>{
  const expected=adaptiveTruth(ADAPTIVE_MODEL,0);
  assert.equal(adaptiveTruth(ADAPTIVE_MODEL).sigmaGain,1);
  assert.notEqual(expected.sigmaGain,1);
  assert.ok(validateAdaptiveTruth(expected,0));
  assert.ok(!validateAdaptiveTruth(expected,1));
  assert.ok(!validateAdaptiveTruth({...expected,sigmaGain:1},0));
  assert.ok(!validateAdaptiveTruth({...expected,recipe:{...expected.recipe,rogue:1}},0));
  const run=(s:number)=>composeState(s,'n3',n,fs,releasedOptions({spectralModel:'adaptive-v7',participantSeed:0}));
  const a=run(seed), b=run(seed+1);
  assert.deepEqual(a.truth.adaptiveModel,expected);
  assert.deepEqual(b.truth.adaptiveModel,expected);
  assert.notDeepEqual(a.channels,b.channels);
});

test('fixed corrections reject common mode, preserve scalp sum and are spectrally selective',()=>{
  const measure=(f:number, deltaBlend:number,sigmaBlend:number)=>{
    const a=at(f);
    adaptContinuous(a,seed,fs,1,{...model,recipe:{...model.recipe,waveUv:0,deltaBlend,sigmaBlend}});
    const residual=minus(a,at(f));
    assert.equal(energy(residual.slice(CHANNELS.length)),0);
    const sum=residual.reduce((v,x)=>v.map((z,i)=>z+x[i]!),new Float64Array(n));
    assert.ok(energy([sum])<1e-13);
    return energy(residual);
  };
  assert.ok(measure(2,1,0)>1e4*measure(13,1,0));
  assert.ok(measure(13,0,1)>1e4*measure(2,0,1));
  const tone=at(2)[0]!;
  const common=silent().map(()=>tone.slice());
  adaptContinuous(common,seed,fs,1,{...model,recipe:{...model.recipe,waveUv:0}});
  assert.ok(energy(minus(common,common.map(()=>tone)))<1e-13);
  assert.throws(()=>adaptContinuous(silent(),seed,fs,1,{...model,matrices:{...model.matrices,delta:[]}}));
});

test('reversing signed field delays reverses isolated scalp gradient timing',()=>{
  const scores=['forward','reverse','synchronous'].map(direction=>{
    const a=silent();
    adaptContinuous(a,seed,fs,1,{...model,recipe:{...model.recipe,waveUv:1},
      direction:direction as 'forward'|'reverse'|'synchronous'});
    const diff=(x:string,y:string)=>a[ALL_CHANNELS.indexOf(x)]!.map((v,i)=>v-a[ALL_CHANNELS.indexOf(y)]![i]!);
    const f=diff('Fp1','F3'),p=diff('P3','O1');
    const dot=(k:number)=>f.slice(fs,-fs).reduce((s,x,i)=>s+x*p[fs+i+k]!,0);
    return (dot(20)-dot(-20))/Math.abs(dot(0));
  });
  assert.ok(scores[0]!>0 && scores[1]!<0 && Math.abs(scores[2]!)<.01);
});

test('v7 preserves events, auxiliaries, and the earlier model outside N3',()=>{
  const pair=(state:'n3'|'n2')=> (['traveling-v6','adaptive-v7'] as const).map(
    spectralModel=>composeState(seed,state,n,fs,releasedOptions({spectralModel,participantSeed:77})));
  const [a,b]=pair('n3');
  for(const key of ['events','respirationBelt','respirationPhase','ecg'] as const) assert.deepEqual(a![key],b![key]);
  assert.deepEqual(a!.truth.regionalModel,b!.truth.regionalModel);
  assert.deepEqual(a!.truth.travelingModel,b!.truth.travelingModel);
  assert.notDeepEqual(a!.channels,b!.channels);
  const [c,d]=pair('n2');
  assert.deepEqual(c!.channels,d!.channels);
  assert.equal(d!.truth.adaptiveModel,undefined);
  assert.throws(()=>composeState(seed,'n3',n,fs,releasedOptions({spectralModel:'adaptive-v7',adaptiveOverride:model})));
});

test('the delayed field obeys source muting and linear voltage scaling',()=>{
  const sample=(gain:number)=>{
    const x=silent();
    adaptContinuous(x,seed,fs,1,{...model,recipe:{...model.recipe,waveUv:3}},gain);
    return energy(x);
  };
  assert.equal(sample(0),0);
  assert.ok(sample(1)>0);
  assert.equal(sample(2),4*sample(1));
});
