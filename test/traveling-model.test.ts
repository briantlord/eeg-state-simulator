import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeState } from '../src/core/generators/compose.ts';
import { CHANNELS, modesOf, weightsFor } from '../src/core/generators/projection.ts';
import { REGIONAL_MODEL } from '../src/core/generators/regionalModel.ts';
import { N3_MODEL } from '../src/core/generators/slowWaveModel.ts';
import {
  TRAVELING_MODEL as recipe, checkTraveling, modeGains, delayedDrive, travelingDrives,
} from '../src/core/generators/travelingModel.ts';
import { releasedOptions } from '../src/core/release.ts';
import { resolveSpectrum } from '../src/core/spectrum.ts';

const fs = 256, seed=76801, n=fs*30;
const sumsq=(x: Float64Array) => x.reduce((s,v)=>s+v*v,0);
const old = releasedOptions({spectralModel:'regional-v5'});
const current = releasedOptions({spectralModel:'traveling-v6'});

test('the mode exponent redistributes power inside each projected family',()=>{
  const gains = modeGains(recipe.flatten);
  for(const patch of ['background','delta','isf_posterior','isf_sensorimotor'] as const){
    const ids = modesOf(patch);
    const energies = ids.map(id=>{
      const w = weightsFor(id).slice(0, CHANNELS.length);
      const center = w.reduce((s,v)=>s+v,0)/w.length;
      return w.reduce((s,v)=>s+(v-center)**2,0);
    });
    const adjusted = ids.map((id,i)=>energies[i]!*gains.get(id)!**2);
    assert.ok(Math.abs(energies.reduce((s,x)=>s+x,0)-adjusted.reduce((s,x)=>s+x,0))<1e-12);
    assert.ok(Math.max(...adjusted)<Math.max(...energies));
    for(const id of ids) assert.equal(modeGains(0).get(id),1);
  }
});

test('forward and reverse latent fields carry an impulse without wrapping',()=>{
  const step=10, f=new Float64Array(120), r=f.slice();
  f[40]=1; r[64]=1;
  for (const [i,region] of (['anterior','central','posterior'] as const).entries()){
    const x=delayedDrive(f,r,region,step,1);
    const y=delayedDrive(f,r,region,step,0);
    assert.equal(x.length,100);
    assert.equal(x.indexOf(1),20+i*step);
    assert.equal(y.indexOf(1),64-i*step);
    assert.equal(sumsq(x),1);
  }
  f[0]=5;
  assert.equal(sumsq(delayedDrive(f,r,'anterior',step,1)),1);
  assert.throws(()=>delayedDrive(f,r,'central',-1,1));
});

test('only selected delta modes acquire the two shared fields at fixed RMS',()=>{
  const drive=travelingDrives(recipe,seed,n,fs);
  const source=Float64Array.from({length:n},(_,i)=>Math.sin(i/fs));
  const x=source.slice(), y=source.slice(), z=new Float64Array(n);
  drive.propagate(x,'delta','anterior');
  drive.propagate(y,'delta_m1','anterior');
  drive.propagate(z,'isf_posterior','posterior');
  assert.notDeepEqual(x,source);
  assert.deepEqual(y,source);
  assert.equal(sumsq(z),0);
  assert.ok(Math.abs(sumsq(x)/sumsq(source)-1)<1e-12);
});

test('sigma modulation has high selectivity and can be ablated',()=>{
  const gain=new Float64Array(n).fill(1);
  const tone=(hz:number)=>gain.map((_,i)=>Math.cos(2*Math.PI*i*hz/fs));
  const drive=travelingDrives(recipe,seed,n,fs);
  const energy=(f:number)=>sumsq(drive.sigma(tone(f),gain)!.slice(fs,-fs));
  assert.ok(energy(13)>1000*Math.max(energy(1),energy(35)));
  assert.equal(travelingDrives({...recipe,sigmaMix:0},seed,n,fs).sigma(tone(13),gain),undefined);
});

test('the zero-mechanism arm is sample-identical to v5 and v6 preserves event and physiological truth',()=>{
  const reference=composeState(seed,'n3',n,fs,old);
  const inactive=composeState(seed,'n3',n,fs,releasedOptions({
    spectralOverride:resolveSpectrum('n3','hmc-v3')!,slowWaveOverride:N3_MODEL,
    regionalOverride:REGIONAL_MODEL,travelingOverride:{...recipe,flatten:0,waveShare:0,sigmaMix:0},
  }));
  const v6=composeState(seed,'n3',n,fs,current);
  assert.deepEqual(inactive.channels,reference.channels);
  assert.notDeepEqual(v6.channels,reference.channels);
  assert.deepEqual(v6.events,reference.events);
  assert.deepEqual(v6.ecg,reference.ecg);
  assert.deepEqual(v6.respirationBelt,reference.respirationBelt);
  assert.deepEqual(v6.truth.travelingModel,recipe);
  assert.deepEqual(v6.truth.regionalModel,reference.truth.regionalModel);
  assert.deepEqual(v6.channels,composeState(seed,'n3',n,fs,current).channels);
});

test('traveling changes only N3 and preserves participant traits there',()=>{
  for(const state of ['wake_eo','wake_ec','n1','n2','rem','n3'] as const){
    const a=composeState(seed,state,n,fs,{...old,participantSeed:0});
    const b=composeState(seed,state,n,fs,{...current,participantSeed:0});
    assert.deepEqual(a.truth.regionalModel,b.truth.regionalModel);
    if(state==='n3') assert.equal(b.truth.regionalModel!.participantSeed,0);
    else {
      assert.deepEqual(a.channels,b.channels);
      assert.equal(b.truth.travelingModel,undefined);
    }
  }
});

test('reject malformed mechanisms and overrides labeled as a released model',()=>{
  for(const defect of [{stepSeconds:-1},{waveShare:1.01},{sigmaOrder:0},{sigmaMix:NaN},
                       {flatten:-1},{forwardShare:Infinity},{waveLoHz:12},{sigmaHiHz:11}]){
    assert.throws(()=>checkTraveling({...recipe,...defect}));
  }
  assert.throws(()=>composeState(seed,'n3',n,fs,{...current,travelingOverride:recipe}));
});
