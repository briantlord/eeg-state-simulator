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
  // The two runtimes produce different low bits for the same recipe. Demand
  // exact recovery of the matching archive and rejection of the other one.
  const linux = process.platform === 'linux' && process.arch === 'x64';
  async function replay(file) {
    await page.locator('#fixed-file').setInputFiles(file);
    await page.waitForFunction(() => document.querySelector('#fixed-mode').dataset.busy === 'false');
  }
  for (const name of ['report.json', 'crop.json']) {
    if (name === 'crop.json') await page.locator('#fixed-edit').click();
    const windowsFile = fileURLToPath(new URL(name, import.meta.url));
    const linuxFile = fileURLToPath(new URL('linux-x64-1.1.0/' + name, import.meta.url));
    const windowsReport = JSON.parse(await readFile(windowsFile, 'utf8'));
    const linuxReport = JSON.parse(await readFile(linuxFile, 'utf8'));
    assert.deepEqual(linuxReport.recording.recipe, windowsReport.recording.recipe);
    assert.deepEqual(linuxReport.spec, windowsReport.spec);
    assert.deepEqual(linuxReport.interval, windowsReport.interval);
    assert.notEqual(linuxReport.recording.rawSha256, windowsReport.recording.rawSha256);
    // Only compare across platforms here. Import and re-export below must
    // match every field exactly, including all sample digests.
    for (const arm of ['a', 'b']) {
      for (const metric of ['recoveredUv', 'isolatedUv', 'chi']) {
        assert.ok(Math.abs(linuxReport[arm][metric] - windowsReport[arm][metric]) < 1e-12);
      }
    }
    await replay(linux ? windowsFile : linuxFile);
    assert.match(await page.locator('#fixed-status').innerText(), /^Exact replay failed/);
    assert.equal(await page.locator('#fixed-verified').isVisible(), false);
    await replay(linux ? linuxFile : windowsFile);
    assert.ok(await page.locator('#fixed-verified').isVisible(), await page.locator('#fixed-status').innerText());
    const download = page.waitForEvent('download');
    await page.locator('#fixed-json').click();
    const received = await buffer(await (await download).createReadStream());
    assert.deepEqual(JSON.parse(received.toString()), linux ? linuxReport : windowsReport);
  }
  assert.deepEqual(errors, []);
  console.log('Verified both exact offline replays and both mismatched report rejections in',
    process.platform, process.arch, browser.version());
} finally {
  await browser.close();
}
