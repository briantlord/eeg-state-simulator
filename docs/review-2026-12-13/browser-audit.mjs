// Build first (npm run build), then run from project root with node.
// Uses only loopback. Set EEG_AUDIT_BROWSER=chrome for installed Chrome.
import {preview} from 'vite';
import {chromium} from '@playwright/test';
import {strict as assert} from 'node:assert';
const server=await preview({preview:{host:'127.0.0.1',port:5198,strictPort:true}});
let browser;
try {
  browser=await chromium.launch({headless:true,channel:process.env.EEG_AUDIT_BROWSER||undefined});
  const page=await browser.newPage({viewport:{width:1280,height:960},deviceScaleFactor:1});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const proto=CanvasRenderingContext2D.prototype, original=proto.setTransform;
    globalThis.traceDraws=0;
    proto.setTransform=function(...args){
      if(this.canvas.id==='trace')globalThis.traceDraws++;
      return original.apply(this,args);
    };
  });
  await page.goto('http://127.0.0.1:5198/');
  await page.locator('#play').click();
  const out={browser:browser.version()};
  Object.assign(out,await page.evaluate(async()=>{
    const el=id=>document.getElementById(id);
    const select=(id,value,type='change')=>{
      el(id).value=value;
      if(el(id).value!==value)throw new Error('invalid option '+id);
      el(id).dispatchEvent(new Event(type,{bubbles:true}));
    };
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const observe=async()=>{await frame();await frame()};
    const elapsed=()=>globalThis.__eegsim.elapsed();
    const stamp=()=>({elapsed:elapsed(),status:el('filter-status').textContent,model:el('spectral-model').value});
    const start=performance.now(), count=globalThis.traceDraws, time=elapsed();
    await new Promise(done=>setTimeout(done,2000));
    const paused={draws:globalThis.traceDraws-count,ms:performance.now()-start,playheadChange:elapsed()-time};
    select('state','n2');select('spectral-model','adaptive-v7');el('reset').click();
    document.querySelector('#ftype button[data-v="causal"]').click();
    globalThis.__eegsim.step(285);
    select('hp-slider','140','input');await observe();
    const comparison=[stamp()];
    for(const model of ['individual-v8','adaptive-v7']){
      const t=performance.now();select('spectral-model',model);
      const ms=performance.now()-t;
      await observe();comparison.push({...stamp(),synchronousMs:ms});
    }
    return {version:el('version').textContent,paused,cutoff:el('hp-val').textContent,comparison};
  }));
  const sizes=()=>page.evaluate(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    const c=document.getElementById('spectrum');
    return {width:innerWidth,css:c.clientWidth,backing:c.width,dpr:devicePixelRatio};
  });
  out.resize=[await sizes()];
  await page.setViewportSize({width:899,height:950});
  out.resize.push(await sizes());
  await page.setViewportSize({width:1280,height:960});
  await page.locator('#state').selectOption('n3');
  await page.locator('#spectral-model').selectOption('individual-v8');
  await page.locator('#participant-seed').fill('78501');
  await page.locator('#participant-seed').blur();
  await page.locator('#ftype button[data-v="zeroPhase"]').click();
  await page.locator('#fullband summary').click();
  await page.locator('#fullband-duration').selectOption('300');
  await page.waitForFunction(()=>document.getElementById('fullband-status').textContent.includes('300 s continuous'));
  out.referenceChanges=await page.evaluate(async()=>{
    const changes=[];
    for(const mode of ['average','linked-mastoid','average']){
      const el=document.getElementById('reference');
      const t=performance.now();
      el.value=mode;el.dispatchEvent(new Event('change',{bubbles:true}));
      const synchronousMs=performance.now()-t;
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      const status=document.getElementById('fullband-status').textContent;
      if(!status.includes(mode)||!status.includes('participant 78501'))throw new Error(status);
      changes.push({mode,synchronousMs,throughTwoFramesMs:performance.now()-t});
    }
    return changes;
  });
  assert.deepEqual(errors,[]);
  out.matchedIntervals=new Set(out.comparison.map(x=>x.status)).size===1;
  console.log(JSON.stringify(out,null,2));
  if(process.argv.includes('--assert-matched')){
    assert.equal(out.matchedIntervals,true,'N2 model change altered the spectrum interval');
    assert.equal(out.comparison[0].elapsed,285,'Unexpected playhead');
  }
} finally {
  if(browser)await browser.close();
  server.httpServer.close();
}
