/** Run after npm run standalone. Exercise the embedded worker without a server. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { buffer } from 'node:stream/consumers';
import { createHash } from 'node:crypto';

const app = new URL(process.env.EEGSIM_RELEASE_URL || '../../../prep/out/phase14/EEG-Simulator-0.21.0.html', import.meta.url);
const browser = await chromium.launch({ channel: process.env.EEGSIM_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined) });
try {
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', r => { if (/^https?:/.test(r.url())) errors.push('Unexpected network request'); });
  await page.goto(app.href);
  const control = key => page.locator('#mx-' + key);
  const ready = () => page.waitForFunction(() => !document.querySelector('#mx-csv').disabled);
  async function download(key) {
    await ready();
    const pending = page.waitForEvent('download');
    await control(key).click();
    return buffer(await (await pending).createReadStream());
  }
  const csv = () => download('csv');
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  await page.locator('#mode-mixer').click();
  const original = await csv();
  const spec = JSON.parse((await download('save')).toString());
  assert.equal(spec.state, 'wake_ec');
  const fs = 256;
  // Independent periodogram on exported O1, no access to the UI's Welch spectrum.
  function measure(bytes) {
    const [header, ...rows] = bytes.toString().trimEnd().split('\n');
    const index = header.split(',').indexOf('O1_uV');
    assert.equal(rows.length, 30 * fs);
    const samples = rows.map(row => Number(row.split(',')[index]));
    assert.ok(samples.every(Number.isFinite));
    let best = 0, peak = 0;
    for (let k = 7 * 30; k <= 14 * 30; k++) {
      let re = 0, im = 0;
      for (const [i, v] of samples.entries()) {
        const angle = 2 * Math.PI * k * i / samples.length;
        re += v * Math.cos(angle);
        im += v * Math.sin(angle);
      }
      const power = re * re + im * im;
      if (power > best) { peak = k / 30; best = power; }
    }
    return { peak, rms: Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length) };
  }
  await control('solo-alpha').click();
  const native = measure(await csv());
  await control('gain-alpha').fill('0.5');
  const half = measure(await csv());
  assert.ok(Math.abs(half.rms / native.rms - 0.5) < 1e-12);
  assert.equal(half.peak, native.peak);
  await control('dial-hz').fill('12.5');
  const edited = await csv();
  const shifted = measure(edited);
  assert.ok(Math.abs(native.peak - 10) < 1 && Math.abs(shifted.peak - 12.5) < 1);
  const preset = await download('save');
  await control('reset').click();
  assert.equal(digest(await csv()), digest(original));
  await control('file').setInputFiles({ name: 'alpha.json', mimeType: 'application/json', buffer: preset });
  await page.waitForFunction(() => document.querySelector('#mx-dial-hz').value === '12.5');
  assert.equal(digest(await csv()), digest(edited));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({
    browser: browser.version(), state: spec.state, seed: spec.seed, reference: spec.reference,
    native, half, shifted, originalSha256: digest(original), editedSha256: digest(edited),
  }, null, 2));
} finally {
  await browser.close();
}
