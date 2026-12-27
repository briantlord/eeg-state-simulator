// Read-only layout experiment. No changes to the production simulator.
// Separate synthesis from montage choice. Retain unreferenced full-rate EEG
// plus both filtered, decimated traces. Every current reference operates
// sample-wise, so it commutes with selecting indices AFTER anti-aliasing.
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {composeState} from '../../src/core/generators/compose.ts';
import {releasedOptions} from '../../src/core/release.ts';
import {GENERATOR_VERSION,scalarValue} from '../../src/core/registry.ts';
import {applyReference} from '../../src/analysis/referencing.ts';
import {applyFilterChain,filterInterval} from '../../src/core/filters/hpf.ts';
import {buildFullBandOverview,fullBandComparison} from '../../src/ui/fullband.ts';

const base={state:'n3',seed:20260728,durationS:300,compose:{spectralModel:'individual-v8',participantSeed:78501}};
const modes=['linked-mastoid','average','laplacian','as-generated','contralateral'];
const fs=scalarValue('fs'),overviewFs=scalarValue('isf_overview_rate'),stride=fs/overviewFs;
assert.ok(Number.isInteger(stride));
const common={order:scalarValue('filter_order'),type:'zeroPhase'};
const comparisonSpec={...common,lowpassHz:null,highpassHz:scalarValue('isf_comparison_hpf')};
const low={...common,lowpassHz:scalarValue('isf_overview_antialias_hz'),highpassHz:null};
const high={...low,highpassHz:comparisonSpec.highpassHz};
function prepare(){
  const generated=composeState(base.seed,base.state,fs*base.durationS,fs,releasedOptions(base.compose));
  const raw=generated.channels;
  assert.ok(generated.truth.infraSlow);
  const down=spec=>raw.map(channel=>{
    const x=applyFilterChain(channel,spec,fs);
    return Float64Array.from({length:Math.ceil(x.length/stride)},(_,i)=>x[i*stride]);
  });
  return {raw,full:down(low),hp:down(high)};
}
function project(cache,mode) {
  const {labels,channels}=applyReference(cache.raw,mode);
  return {raw:channels,labels,fs,overviewFs,durationS:base.durationS,comparisonSpec,
    interval:filterInterval(channels[0].length,high,fs),hasNamedInfraSlowTruth:true,
    overviewRaw:applyReference(cache.full,mode).channels,overviewHighPassed:applyReference(cache.hp,mode).channels};
}
function run(fn) {
  const t=performance.now(),record=fn(),comparison=fullBandComparison(record,'Fz');
  return {ms:+(performance.now()-t).toFixed(3),record,comparison};
}
const result={version:GENERATOR_VERSION,node:process.version,base,cases:[]};
const t=performance.now(),cache=prepare();
result.prepareMs=+(performance.now()-t).toFixed(2);
result.retainedMiB=+(Object.values(cache).flat().reduce((n,c)=>n+c.byteLength,0)/1048576).toFixed(3);
for(const mode of modes){
  const expected=run(()=>buildFullBandOverview({...base,reference:mode}));
  const actual=run(()=>project(cache,mode));
  assert.deepStrictEqual(actual.record,expected.record);
  assert.deepStrictEqual(actual.comparison,expected.comparison);
  for(const name of ['raw','overviewRaw','overviewHighPassed']){
    actual.record[name].forEach((x,i)=>assert.ok(Buffer.from(x.buffer,x.byteOffset,x.byteLength)
      .equals(Buffer.from(expected.record[name][i].buffer,expected.record[name][i].byteOffset,x.byteLength))));
  }
  result.cases.push({mode,rebuildMs:expected.ms,fromCacheMs:actual.ms,identical:true});
}
console.log(JSON.stringify(result,null,2));
