import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeState } from '../src/core/generators/compose.ts';
import { CHANNELS, weightsFor, modesOf } from '../src/core/generators/projection.ts';
import {
  REGIONAL_MODEL, deltaModes, regionalDrives, regionalTruth, validateRegionalTruth,
} from '../src/core/generators/regionalModel.ts';
import { N3_MODEL, slowEnvelope } from '../src/core/generators/slowWaveModel.ts';
import { releasedOptions } from '../src/core/release.ts';
import { resolveSpectrum } from '../src/core/spectrum.ts';

const fs=256, seed=75102, n=fs*30;
const baseline={...REGIONAL_MODEL, regionalShare:0, centralShare:0, posteriorShare:0,
  broadbandShare:0, slowScale:1};
const sumsq=(x: Float64Array) => x.reduce((s,v)=>s+v*v,0);

test('regional ablation with no change exactly replays the v4 waveform', () => {
  const v4=composeState(seed, 'n3', n, fs, releasedOptions({spectralModel:'hmc-v4'}));
  const nullArm=composeState(seed,'n3',n,fs,releasedOptions({
    spectralOverride:resolveSpectrum('n3','hmc-v3')!, slowWaveOverride:N3_MODEL, regionalOverride:baseline,
  }));
  assert.deepEqual(v4.channels, nullArm.channels);
  assert.deepEqual(v4.events, nullArm.events);
  assert.equal(nullArm.truth.spectralModel,undefined);
});

test('regional gains separate time courses at fixed source mean square', () => {
  const x = Float64Array.from({length: n}, (_,i) => Math.sin(i/fs));
  const original=slowEnvelope(seed, n, fs, N3_MODEL);
  const goal=sumsq(x.map((v,i) => v*original[i]!));
  const sources=regionalDrives(regionalTruth({...baseline, regionalShare:.75}),seed,fs,original);
  const front=x.slice(), back=x.slice();
  sources.slow(front,'anterior');
  sources.slow(back,'posterior');
  assert.ok(Math.abs(sumsq(front)/goal-1)<1e-12);
  assert.ok(Math.abs(sumsq(back)/goal-1)<1e-12);
  assert.notDeepEqual(front,back);
  const silent=new Float64Array(n);
  sources.slow(silent,'central');
  assert.equal(sumsq(silent),0);
});

test('redistribution preserves expected CAR energy and uses independent patch weights', () => {
  function energies(r: typeof REGIONAL_MODEL) {
    const byRegion = {anterior:0,central:0,posterior:0};
    for(const {gen,region,scale} of deltaModes(r)){
      const w=weightsFor(gen).slice(0,CHANNELS.length);
      const mean=w.reduce((a,v)=>a+v,0)/w.length;
      byRegion[region]+=scale**2*w.reduce((a,v)=>a+(v-mean)**2,0);
    }
    return byRegion;
  }
  const energy=energies(baseline).anterior;
  const mix=energies({...baseline,centralShare:.15,posteriorShare:.4});
  assert.ok(Math.abs(mix.anterior/energy-.45)<1e-12);
  assert.ok(Math.abs(mix.central/energy-.15)<1e-12);
  assert.ok(Math.abs(mix.posterior/energy-.4)<1e-12);
});

test('stable traits are distinct from realization draws, schedules and auxiliary controllers', () => {
  const simulate = (realization: number, person: number) => composeState(realization,'n3',n,fs,
    releasedOptions({spectralModel:'regional-v5',participantSeed:person}));
  const a=simulate(seed,0), b=simulate(seed,0xffffffff), again=simulate(seed+1,0);
  assert.deepEqual(a.truth.regionalModel,again.truth.regionalModel);
  assert.notDeepEqual(a.truth.regionalModel?.traits,b.truth.regionalModel?.traits);
  assert.notDeepEqual(a.channels,b.channels);
  assert.notDeepEqual(a.channels,again.channels);
  assert.deepEqual(a.events,b.events);
  assert.deepEqual(a.ecg,b.ecg);
  assert.deepEqual(a.respirationBelt,b.respirationBelt);
  assert.ok(a.channels.every(x=>x.every(Number.isFinite)));
  assert.ok(validateRegionalTruth(a.truth.regionalModel,0));
  assert.ok(!validateRegionalTruth(b.truth.regionalModel,0));
  assert.ok(!validateRegionalTruth({...a.truth.regionalModel, traits:b.truth.regionalModel!.traits},0));
  const {anterior,central,posterior}=a.truth.regionalModel!.traits;
  assert.ok(Math.abs(anterior*central*posterior-1)<1e-12);
});

test('each regional delta carrier has its own declared template and matching driver ordinal', () => {
  const trial = {...baseline, centralShare: .15, posteriorShare: .4};
  const result = composeState(seed, 'n3', n, fs, releasedOptions({
    spectralOverride:resolveSpectrum('n3','hmc-v3')!, slowWaveOverride:N3_MODEL, regionalOverride:trial,
  }));
  const target=result.truth.infraSlow!.modulation.find(m => m.targetSource === 'delta')!;
  const family=modesOf(target.driverFamily);
  const modes=deltaModes(trial);
  assert.deepEqual(target.targetModeIds, modes.map(m => m.gen));
  assert.deepEqual(target.driverModeIds, modes.map(m => family[m.k % family.length]));
  assert.equal(new Set(target.targetModeIds).size, modes.length);
});

test('v5 preserves wake and other sleep signals and refuses mislabeled overrides', () => {
  for(const state of ['n1','n2','rem','wake_ec','wake_eo'] as const){
    const a=composeState(seed,state,n,fs,releasedOptions({spectralModel:'hmc-v4'}));
    const b=composeState(seed,state,n,fs,releasedOptions({spectralModel:'regional-v5',participantSeed:7}));
    assert.deepEqual(a.channels,b.channels);
    assert.deepEqual(a.events,b.events);
    assert.equal(b.truth.regionalModel,undefined);
  }
  for(const patch of [{regionalShare:NaN},{centralShare:.9,posteriorShare:.2},{slowScale:0},{amplitudeSpread:-.2}]){
    assert.throws(()=>regionalTruth({...baseline,...patch}),/recipe/);
  }
  assert.throws(()=>composeState(1,'n3',n,fs,releasedOptions({participantSeed:1})),/requires/);
  assert.throws(()=>composeState(1,'n3',n,fs,releasedOptions({regionalOverride:baseline})),/unnamed/);
});
