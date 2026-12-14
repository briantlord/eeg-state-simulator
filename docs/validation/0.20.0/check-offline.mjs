/** After npm run standalone, verify same-engine replay in the release browser. */
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { buffer } from 'node:stream/consumers';

const app = new URL(process.env.EEGSIM_RELEASE_URL || '../../../prep/out/phase10/EEG-Simulator-0.20.0.html', import.meta.url);
const browser = await chromium.launch({ channel: process.env.EEGSIM_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined) });
try {
  const context = await browser.newContext({ offline: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/^https?:/.test(r.url())) errors.push('Unexpected network request'); });
  await page.goto(app.href);
  await page.waitForFunction(() => globalThis.__eegsim?.elapsed() > 0);
  await page.locator('#play').click();
  await page.locator('#fullband summary').click();
  await page.waitForFunction(() => {
    const panel = document.querySelector('#fullband');
    return panel.dataset.synthesisCount === '1' && panel.dataset.busy === 'false';
  });
  await page.locator('#mode-fixed').click();
  for (const name of ['report.json', 'crop.json']) {
    if (name === 'crop.json') await page.locator('#fixed-edit').click();
    const file = fileURLToPath(new URL(name, import.meta.url));
    await page.locator('#fixed-file').setInputFiles(file);
    await page.waitForFunction(() => document.querySelector('#fixed-mode').dataset.busy === 'false');
    assert.ok(await page.locator('#fixed-verified').isVisible(), await page.locator('#fixed-status').innerText());
    const download = page.waitForEvent('download');
    await page.locator('#fixed-json').click();
    const received = await buffer(await (await download).createReadStream());
    assert.deepEqual(JSON.parse(received.toString()), JSON.parse(await readFile(file, 'utf8')));
  }
  assert.deepEqual(errors, []);
  console.log('Verified offline preview, continuous view and exact replay of both reports in', browser.version());
} finally {
  await browser.close();
}
