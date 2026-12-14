/** Run after npm run standalone. Check exported samples without the simulator DSP. */
import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import assert from 'node:assert/strict';

const app = new URL(process.env.EEGSIM_RELEASE_URL || '../../../prep/out/phase15/EEG-Simulator-0.22.0.html', import.meta.url);
app.hash = '#mixer';
const browser = await chromium.launch({ channel: process.env.EEGSIM_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined) });
try {
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  const el = id => page.locator('#mx-' + id);
  const ready = () => page.waitForFunction(() => !document.getElementById('mx-csv')?.disabled &&
    document.getElementById('mixer-mode')?.getAttribute('aria-busy') === 'false');
  async function download(key) {
    await ready();
    const pending = page.waitForEvent('download');
    await el(key).click();
    return buffer(await (await pending).createReadStream());
  }
  const csv = () => download('csv');
  const digest = data => createHash('sha256').update(data).digest('hex');
  const table = data => data.toString().trim().split('\n').slice(1).map(row => row.split(','));
  await page.goto(app.href);
  await ready();
  await el('dial-hz').fill('11.5');
  const initial = await csv();
  const original = table(initial);
  assert.equal(original.length, 30 * 256);
  await el('artifacts').click();
  await el('enable').click();
  const blink = table(await csv());
  const events = table(await download('events-csv'));
  assert.equal(events.length, 6);
  const fp1 = [], o1 = [];
  let changed = 0;
  for (const [i, row] of blink.entries()) {
    const before = original[i];
    const inside = events.some(r => Number(r[3]) <= i && i < Number(r[4]));
    if (!inside) assert.deepEqual(row, before);
    if (before[2] !== row[2]) changed++;
    fp1.push(Number(row[2]) - Number(before[2]));
    o1.push(Number(row[19]) - Number(before[19]));
  }
  assert.equal(changed, events.reduce((n, r) => n + Number(r[4]) - Number(r[3]), 0));
  const rms = x => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
  assert.ok(rms(fp1) > rms(o1));
  await el('mute-blink').click();
  // The harmonic dial controls the raw electrodes. Subtracting a mixture
  // of different mastoid phases changes the measured amplitude ratio.
  await el('reference').selectOption('as-generated');
  const raw = table(await csv());
  await el('mute-mains').click();
  await el('dial-harmonic').fill('25');
  const line = table(await csv()).map((row, i) => Number(row[2]) - Number(raw[i][2]));
  const amplitude = (hz, samples = line) => {
    let re = 0, im = 0;
    for (const [i, v] of samples.entries()) {
      const a = 2 * Math.PI * hz * i / 256;
      re += v * Math.cos(a);
      im += v * Math.sin(a);
    }
    return 2 * Math.hypot(re, im) / samples.length;
  };
  assert.ok(Math.abs(amplitude(120) / amplitude(60) - 0.25) < 1e-10);
  assert.ok(amplitude(50) < 1e-10);
  await el('reference').selectOption('linked-mastoid');
  const linked = table(await csv()).map((row, i) => Number(row[2]) - Number(original[i][2]));
  const linkedRatio = amplitude(120, linked) / amplitude(60, linked);
  assert.ok(Math.abs(linkedRatio - 0.1342270825104744) < 1e-9);
  for (const key of ['blink','saccade','emg','ecg','pop','drift','contact']) {
    await el('mute-' + key).click();
  }
  const combined = await csv();
  const marks = await download('events-csv');
  assert.equal(new Set(table(marks).map(row => row[0])).size, 8);
  const recipe = await download('save');
  await el('bypass').click();
  assert.equal(digest(await csv()), digest(initial));
  await el('reset').click();
  await ready();
  await el('file').setInputFiles({ name: 'artifacts.json', mimeType: 'application/json', buffer: recipe });
  await page.waitForFunction(() => document.getElementById('mx-count').textContent === '8');
  assert.equal(digest(await csv()), digest(combined));
  assert.equal(digest(await download('events-csv')), digest(marks));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    browser: browser.version(), blinkSamples: changed, fp1Rms: rms(fp1), o1Rms: rms(o1),
    linkedRatio, harmonicRatio: amplitude(120) / amplitude(60), events: table(marks).length,
    underlying: digest(initial), allArtifacts: digest(combined),
  }, null, 2));
} finally {
  await browser.close();
}
