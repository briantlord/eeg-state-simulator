// Run from the project root with Node 22.12+ and --experimental-strip-types.
// Emits numerical measurements only. Uses no recordings or network.
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { composeState } from '../../src/core/generators/compose.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { GENERATOR_VERSION, scalarValue } from '../../src/core/registry.ts';
import { SignalStream } from '../../src/ui/stream.ts';
import { applyReference } from '../../src/analysis/referencing.ts';
import { buildFullBandOverview } from '../../src/ui/fullband.ts';
const fs = scalarValue('fs'), seed = 20260728;
const spec = {highpassHz:0.005,lowpassHz:35,type:'zeroPhase',order:scalarValue('filter_order')};
const selected = {spectralModel:'individual-v8',participantSeed:78501};
const generate = (secs, opts, state='n3', start=seed) => composeState(start,state,secs*fs,fs,releasedOptions(opts));
const hash = tracks => {
  const h = createHash('sha256');
  for(const a of tracks) h.update(a);
  return h.digest('hex');
};
function compare(a,b) {
  const n=a.length;
  let xx=0, yy=0, xy=0, sx=0, sy=0, err=0, equal=0;
  for(let i=0;i<n;i++){
    const x=a[i],y=b[i];
    sx+=x; sy+=y; xx+=x*x; yy+=y*y; xy+=x*y;
    err+=(x-y)**2; equal+=x===y;
  }
  return {n,equal,rmseUv:Math.sqrt(err/n),r:(xy-sx*sy/n)/Math.sqrt((xx-sx*sx/n)*(yy-sy*sy/n))};
}
function time(fn) {
  const start=performance.now();
  const result=fn();
  return [+(performance.now()-start).toFixed(2), result];
}
function timings(fn) {
  const runs=Array.from({length:3},()=>time(fn)[0]);
  return {runsMs:runs,medianMs:runs.toSorted((a,b)=>a-b)[1]};
}
function buffers(objects) {
  const seen=new Set(), buffers=new Set();
  function visit(value){
    if(!value||typeof value!=='object'||seen.has(value))return;
    seen.add(value);
    if(ArrayBuffer.isView(value))buffers.add(value.buffer);
    else if(value instanceof ArrayBuffer)buffers.add(value);
    else if(value instanceof Map || value instanceof Set){for(const x of value.values())visit(x)}
    else for(const child of Object.values(value))visit(child);
  }
  visit(objects);
  return {buffers:buffers.size,MiB:+([...buffers].reduce((sum,b)=>sum+b.byteLength/1048576,0)).toFixed(2)};
}
if(process.argv.includes('--profile')){
  for(let i=0;i<4;i++)generate(300,selected);
  process.exitCode=0;
} else {
 const out={version:GENERATOR_VERSION,node:process.version,platform:process.platform,fs,seed,spec,selected};
 const models=[undefined,'hmc-v3','hmc-v4','regional-v5','traveling-v6','adaptive-v7','individual-v8'];
 const opts = spectralModel => spectralModel ? {spectralModel,...(models.indexOf(spectralModel)>2?{participantSeed:78501}:{})} : {};
 generate(90,selected);
 out.timings={};
 for(const [name,c] of [['reference',{}],['individual',selected]]) {
   const run=out.timings[name]={};
   for(const d of [30,90,300,600])run[d]=timings(()=>generate(d,c));
 }
 const options={seed,state:'n3',durationS:300,reference:'linked-mastoid',compose:selected};
 out.fullBand300=timings(()=>buildFullBandOverview(options));
 const single=generate(300,selected);
 out.reReference300=timings(()=>applyReference(single.channels,'average'));
 const stream=new SignalStream({seed,state:'n3',...selected});
 const first=hash(stream.channels);
 out.firstEqualsSameLength=first===hash(generate(90,selected).channels);
 const atFz=tracks=>{const data=applyReference(tracks,'linked-mastoid');return data.channels[data.labels.indexOf('Fz')]};
 out.prefixFzLinked=compare(atFz(stream.channels),atFz(single.channels));
 out.prefixAcrossSeeds=[seed,seed+1,seed+2,seed+3,seed+4].map(k=>{
    const a=generate(90,selected,'n3',k),b=generate(300,selected,'n3',k);
    return {seed:k,...compare(atFz(a.channels),atFz(b.channels))};
 });
 out.uniqueChannelHashes30={};
 for(const state of ['n2','n3']){
   const grouped={};
   for(const model of models) (grouped[hash(generate(30,opts(model),state).channels)]??=[]).push(model??'reference');
   out.uniqueChannelHashes30[state]=grouped;
 }
 out.streams=[];
 for(const state of ['n2','n3']){
   const retained=[];
   for(const model of models) {
     const [start,s]=time(()=>new SignalStream({state,seed,...opts(model)}));
     const [firstFilter]=time(()=>s.filtered(spec));
     const initial=buffers(s);
     const [replay]=time(()=>s.advance(270));
     const [nextFilter]=time(()=>s.filtered(spec));
     retained.push(s);
     out.streams.push({state,model:model??'reference',start,firstFilter,initial,replay,nextFilter,after270:buffers(s),allSoFar:buffers(retained)});
   }
 }
 console.log(JSON.stringify(out,null,2));
}
