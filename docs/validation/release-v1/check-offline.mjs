/** Browser downloads from the standalone artifact supply the Python reader tests. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import pkg from '../../../package.json' with { type: 'json' };

const app = new URL(process.env.EEGSIM_RELEASE_URL || `../../../prep/out/phase22/EEG-Simulator-${pkg.version}.html`, import.meta.url);
const output = resolve(process.env.EEGSIM_EVIDENCE_DIR || fileURLToPath(new URL('../../../prep/out/phase22/verification/', import.meta.url)));
await mkdir(output, { recursive: true });
assert.equal(app.protocol, 'file:');
const browser = await chromium.launch({
  channel: process.env.EEGSIM_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
});
const errors = [];
const evidence = { browser: browser.version(), standalone: await digest(app), cases: [] };
async function digest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}
try {
  for (const [id, mode] of [['score', 'mixer'], ['blink', 'lab'], ['spindle', 'inspect'], ['control', 'compare']]) {
    const page = await browser.newPage({ offline: true });
    page.on('pageerror', err => errors.push(err.message));
    page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
    const el = key => page.locator('#' + key);
    const click = key => el(key).click();
    const ready = key => page.locator('#' + key + '-mode[aria-busy=false]:visible').waitFor();
    const status = async () => {
      await el('studio-stop').waitFor({ state: 'hidden' });
      return el('studio-status').textContent();
    };
    async function download(key, ext) {
      const pending = page.waitForEvent('download', { timeout: 90000 });
      await click(key);
      const file = await pending;
      assert.ok(file.suggestedFilename().endsWith('.' + ext));
      const path = join(output, id + '.' + ext);
      await file.saveAs(path);
      return path;
    }
    await page.goto(app.href + '#mixer');
    await ready('mixer');
    await click('studio-gallery');
    await click('example-' + id);
    await ready(mode);
    if (id === 'blink') {
      await click('lab-ica');
      await ready('lab');
      await el('lab-ic-exclude-1').check();
      await ready('lab');
    }
    if (id === 'score') {
      await click('studio-fork');
      await ready('mixer');
      await click('mode-compare');
      await ready('compare');
      await el('cmp-b-threshold').fill('50');
      await el('cmp-b-threshold').blur();
      await ready('compare');
      await el('cmp-trials').fill('2');
      await click('cmp-run');
      await ready('compare');
    }
    await click('mode-export');
    const original = await digest(await download('studio-save', 'json'));
    const edf = await digest(await download('out-save-edf', 'edf'));
    const set = await digest(await download('out-save-set', 'set'));
    const path = await download('out-save-package', 'zip');
    await page.reload();
    await el('studio-file').setInputFiles(path);
    await page.waitForFunction(() => /verified/i.test(document.querySelector('#studio-status').textContent)
      || document.querySelector('#studio-status').dataset.error === 'true', undefined, { timeout: 90000 });
    assert.match(await status(), /Recording verified/);
    await ready('mixer');
    const replay = await digest(await download('studio-save', 'json'));
    assert.equal(replay, original);
    evidence.cases.push({ id, zip: await digest(path), edf, set, project: original, verifiedReplay: true });
    console.log(id, 'offline downloads and exact ZIP replay verified');
    await page.close();
  }
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'offline.json'), JSON.stringify(evidence, null, 2) + '\n');
} finally {
  await browser.close();
}
