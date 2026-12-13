/**
 * Paired production browser probe. Run once per build on the same idle machine.
 *
 * node docs/validation/0.19.0/browser-performance.mjs --baseline --dist PATH_TO_0.18.1_DIST
 * node docs/validation/0.19.0/browser-performance.mjs
 *
 * Serve static bundles on loopback only. No absolute paths or raw EEG enter the report.
 * A frame gap is the time between callbacks in the page, not a GPU presentation metric.
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const { values } = parseArgs({
  options: { baseline: { type: 'boolean', default: false }, dist: { type: 'string', default: 'dist' } },
});
const server = await preview({
  configFile: false, logLevel: 'silent', build: { outDir: resolve(values.dist) },
  preview: { host: '127.0.0.1', port: 0, strictPort: true },
});
let browser;
try {
  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  browser = await chromium.launch({
    headless: true, channel: process.env.EEGSIM_BROWSER_CHANNEL || process.env.EEG_AUDIT_BROWSER || 'chrome',
  });
  const viewport = { width: 1280, height: 960 };
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.name));
  await page.addInitScript(() => {
    // Both trace renderers and the spectrum set a canvas transform once per draw.
    const original = CanvasRenderingContext2D.prototype.setTransform;
    const draws = globalThis.auditDraws = Object.create(null);
    CanvasRenderingContext2D.prototype.setTransform = function (...args) {
      const id = this.canvas.id;
      draws[id] = (draws[id] ?? 0) + 1;
      return original.apply(this, args);
    };
  });
  await page.goto(origin + '/');
  await page.waitForFunction(() => document.querySelector('#version').textContent.includes('physiology-v1')
    && globalThis.__eegsim.elapsed() > 0);
  await page.locator('#play').click();
  const report = await page.evaluate(async baseline => {
    const el = id => document.getElementById(id);
    const active = () => baseline || el('trace').dataset.busy === 'false';
    const elapsed = () => globalThis.__eegsim.elapsed();
    const frame = () => new Promise(done => requestAnimationFrame(() => done(performance.now())));
    const ready = async (condition = active) => {
      const start = performance.now();
      do {
        await frame();
        if (performance.now() - start > 45000) throw Error('Timed out waiting for a settled display');
      } while (!condition());
      await frame();
    };
    const select = (id, value, type = 'change') => {
      el(id).value = value;
      if (el(id).value !== value) throw Error('Missing control option in ' + id);
      el(id).dispatchEvent(new Event(type, { bubbles: true }));
    };
    const drawCount = id => globalThis.auditDraws[id] ?? 0;
    const round = x => Number(x.toFixed(2));
    const digest = async id => {
      const c = el(id);
      if (c.hidden || !c.clientWidth || !c.clientHeight || !drawCount(id)) throw Error('Empty ' + id);
      // Use the same PNG path as the regression tests. Repeated getImageData()
      // can change the rendering backend of the canvas under test.
      const pixels = new TextEncoder().encode(c.toDataURL());
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', pixels));
      return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    };
    const measure = async (action, condition) => {
      const start = await frame();
      action();
      const synchronousMs = performance.now() - start;
      let prior = start, maxFrameGapMs = 0, frames = 0, throughReadyMs;
      const tick = async () => {
        const at = await frame();
        maxFrameGapMs = Math.max(maxFrameGapMs, at - prior);
        prior = at;
        frames++;
        if (at - start > 45000) throw Error('Timed out measuring a control change');
      };
      // The old render is queued in rAF, the new render awaits a worker. Wait for
      // the actual target and both paints, then take two more callback samples.
      do { await tick(); } while (!active() || !condition());
      throughReadyMs = prior - start;
      await tick();
      await tick();
      return {
        synchronousMs: round(synchronousMs), throughReadyMs: round(throughReadyMs),
        throughTwoMoreFramesMs: round(prior - start), maxFrameGapMs: round(maxFrameGapMs), frames,
      };
    };
    await ready();
    const appVersion = el('version').textContent.match(/app v([\d.]+)/)?.[1] ?? '0.18.1';
    const version = el('version').textContent.match(/generator v([\d.]+)/)?.[1];
    if (!version || el('play').textContent !== 'play') throw Error('Unexpected initial view');
    const t0 = performance.now(), initial = drawCount('trace'), playhead = elapsed();
    await new Promise(resolve => setTimeout(resolve, 2000));
    const paused = { draws: drawCount('trace') - initial, ms: round(performance.now() - t0),
      playheadChange: elapsed() - playhead };
    select('state', 'n2');
    await ready();
    select('spectral-model', 'adaptive-v7');
    await ready();
    document.querySelector('#ftype button[data-v="causal"]').click();
    await ready();
    el('reset').click();
    await ready();
    await globalThis.__eegsim.step(285);
    await ready();
    select('hp-slider', '140', 'input');
    await ready();
    const interval = async () => {
      const { startSample, endSample, filterStart } = el('spectrum').dataset;
      return { model: el('spectral-model').value, elapsed: elapsed(), startSample: Number(startSample),
        endSample: Number(endSample), filterStart: Number(filterStart), pzSha256: await digest('spectrum') };
    };
    const comparison = [await interval()];
    for (const [model, label] of [['individual-v8', 'Individual v8'], ['adaptive-v7', 'Adaptive v7']]) {
      const timing = await measure(() => select('spectral-model', model),
        () => el('version').textContent.includes(label));
      comparison.push({ ...await interval(), ...timing });
    }
    const cutoff = el('hp-val').textContent;
    select('state', 'n3');
    await ready();
    select('spectral-model', 'individual-v8');
    await ready();
    select('participant-seed', '78501');
    await ready();
    document.querySelector('#ftype button[data-v="zeroPhase"]').click();
    await ready();
    // Set duration while closed. The opening action should synthesize just one record.
    select('fullband-duration', '300');
    const host = el('fullband');
    const count = () => baseline ? null : Number(host.dataset.synthesisCount);
    const seed = Number(el('seed').value);
    const full = async (mode, action) => {
      const traces = drawCount('fullband-trace'), spectra = drawCount('fullband-spectrum');
      const timing = await measure(action, () => {
        const status = el('fullband-status').textContent;
        return (baseline || host.dataset.busy === 'false') && host.dataset.recordKey
          && status.includes('n3') && status.includes('seed ' + seed) && status.includes(mode)
          && status.includes('Individual v8') && status.includes('participant 78501')
          && status.includes('300 s continuous record') && drawCount('fullband-trace') > traces
          && drawCount('fullband-spectrum') > spectra;
      });
      return { mode, ...timing, synthesisCount: count(), fzTraceSha256: await digest('fullband-trace'),
        fzSpectrumSha256: await digest('fullband-spectrum') };
    };
    const opening = await full('linked-mastoid', () => { host.open = true; });
    const referenceChanges = [];
    for (const mode of ['average', 'laplacian', 'as-generated', 'contralateral', 'linked-mastoid']) {
      referenceChanges.push(await full(mode, () => select('reference', mode)));
    }
    return { appVersion, version, paused, cutoff, comparison, seed, opening, referenceChanges };
  }, values.baseline);

  const sizes = () => page.evaluate(async baseline => {
    const host = document.getElementById('fullband');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const start = performance.now();
    const canvases = ['trace', 'spectrum', 'fullband-trace', 'fullband-spectrum'].map(id => document.getElementById(id));
    do {
      await frame(); await frame();
      if (performance.now() - start > 5000) throw Error('Resize did not settle');
    } while ((!baseline && host.dataset.busy !== 'false')
      || canvases.some(c => !c.clientWidth || c.width !== Math.floor(c.clientWidth * devicePixelRatio)));
    return { width: innerWidth, synthesisCount: baseline ? null : Number(host.dataset.synthesisCount),
      canvases: canvases.map(c => ({ id: c.id, css: c.clientWidth, backing: c.width })) };
  }, values.baseline);
  const resize = [await sizes()];
  await page.setViewportSize({ width: 899, height: 950 });
  resize.push(await sizes());
  await page.setViewportSize(viewport);
  resize.push(await sizes());

  assert.deepEqual(errors, []);
  assert.equal(report.paused.playheadChange, 0);
  assert.equal(report.cutoff, '0.020 Hz');
  const n2 = report.comparison[0];
  for (const row of report.comparison) {
    assert.equal(row.elapsed, 285);
    assert.equal(row.filterStart, 180 * 256);
    assert.ok(row.startSample > 285 * 256);
    assert.equal(row.startSample, n2.startSample);
    assert.equal(row.endSample, 360 * 256);
    assert.equal(row.pzSha256, n2.pzSha256);
  }
  const last = report.referenceChanges.at(-1);
  assert.equal(last.fzTraceSha256, report.opening.fzTraceSha256);
  assert.equal(last.fzSpectrumSha256, report.opening.fzSpectrumSha256);
  if (values.baseline) {
    assert.equal(report.version, '0.18.1');
    assert.ok(report.paused.draws > 0, 'Expected an active baseline display loop');
  } else {
    assert.equal(report.paused.draws, 0, 'Idle playback kept redrawing');
    for (const item of [report.opening, ...report.referenceChanges, ...resize]) {
      assert.equal(item.synthesisCount, 1, 'Repeated continuous synthesis');
    }
  }
  const median = key => report.referenceChanges.map(item => item[key]).sort((a,b) => a-b)[2];
  console.log(JSON.stringify({
    browser: browser.version(), node: process.version, platform: process.platform, baseline: values.baseline,
    viewport, deviceScaleFactor: 1, ...report, resize,
    medianReferenceReadyMs: median('throughReadyMs'),
    maxReferenceFrameGapMs: Math.max(...report.referenceChanges.map(item => item.maxFrameGapMs)),
  }, null, 2));
} finally {
  if (browser) await browser.close();
  await server.close();
}
