/** Run after npm run standalone. Recompute scores from the downloaded samples
 * without importing the simulator's signal processing or scoring modules. */
import { chromium } from '@playwright/test';
import { buffer } from 'node:stream/consumers';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const app = new URL(process.env.EEGSIM_RELEASE_URL || '../../../prep/out/phase16/EEG-Simulator-0.23.0.html', import.meta.url);
app.hash = '#lab';
const browser = await chromium.launch({ channel: process.env.EEGSIM_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined) });
try {
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  const el = id => page.locator('#lab-' + id);
  const ready = () => page.locator('#lab-csv:enabled').waitFor();
  async function download(key) {
    await ready();
    // The audit saves over 60 files through one offline tab. Keep the
    // requests spaced apart and release each file before starting the next.
    await delay(300);
    const [file] = await Promise.all([page.waitForEvent('download'), el(key).click()]);
    try {
      return await buffer(await file.createReadStream());
    } finally {
      await file.delete();
    }
  }
  const report = async () => JSON.parse((await download('save')).toString());
  const close = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-9, `${a} differs from ${b}`);
  const names = ['before', 'after', 'residual', 'distortion', 'neuralChange'];
  function checkRms(sums, count, scores) {
    for (const [k, key] of names.entries()) close(Math.sqrt(sums[k] / count), scores[key]);
  }
  async function audit(run) {
    const pooled = names.map(() => 0);
    let mask;
    assert.equal(run.channels.length, 19);
    for (const [c, channel] of run.channels.entries()) {
      await el('lead').selectOption(String(c));
      const bytes = await download('csv').catch(error => {
        throw new Error(`CSV download failed for ${channel.lead} (index ${c})`, { cause: error });
      });
      const rows = bytes.toString().trimEnd().split('\n').slice(1);
      assert.equal(rows.length, 7680);
      const sums = names.map(() => 0);
      let count = 0, rejected = '';
      for (const [i, line] of rows.entries()) {
        const row = line.split(',');
        assert.equal(row.length, 11);
        assert.equal(row[2], channel.lead);
        const [index, time, , gap, target, input, output, error, residual, change, neural] = row.map(Number);
        assert.equal(index, i);
        assert.equal(time, i / 256);
        assert.ok(gap === 0 || gap === 1);
        rejected += gap;
        if (gap) {
          assert.ok(row.slice(6).every(s => !s));
          continue;
        }
        assert.ok(row.slice(4).every(s => s && Number.isFinite(Number(s))));
        close(output - target, error);
        close(residual + change, error);
        const values = [input - target, output - target, residual, change, neural];
        for (let j = 0; j < values.length; j++) sums[j] += values[j] ** 2;
        count++;
      }
      mask ??= rejected;
      assert.equal(rejected, mask);
      assert.equal(count, run.retained);
      checkRms(sums, count, channel);
      for (let k = 0; k < sums.length; k++) pooled[k] += sums[k];
    }
    checkRms(pooled, run.retained * run.channels.length, run.overall);
    await el('lead').selectOption({ label: run.lead });
  }

  await page.goto(app.href);
  const notch = await report();
  assert.equal(notch.experiment.settings.filters.notch, 60);
  assert.equal(notch.retained, 7680);
  assert.ok(notch.overall.after < notch.overall.before);
  assert.ok(await page.locator('.lc-clipped').isHidden());
  await audit(notch);
  await el('ica').click();
  assert.deepEqual((await report()).overall, notch.overall);
  await el('ic-exclude-1').check();
  const bytes = await download('save');
  const ic = JSON.parse(bytes.toString());
  assert.deepEqual(ic.experiment.settings.excluded, [0]);
  assert.ok(ic.overall.after < notch.overall.after);
  assert.ok(ic.overall.neuralChange > notch.overall.neuralChange);
  await audit(ic);

  await el('input').selectOption('motion');
  const motion = await report();
  assert.ok(motion.retained > 0 && motion.retained < 7680);
  assert.equal(motion.overall.after, motion.overall.before);
  await audit(motion);
  await el('file').setInputFiles({ name: 'saved.json', mimeType: 'application/json', buffer: bytes });
  await page.waitForFunction(() => document.getElementById('lab-input').value === 'file');
  assert.deepEqual(await download('save'), bytes);
  assert.deepEqual(errors, []);
  console.log(browser.version(), 'Verified all 19 leads in three cases and exact ICA report replay.');
  for (const [label, record] of Object.entries({ notch, ic, motion })) {
    console.log(label, record.retained, JSON.stringify(record.overall));
  }
} finally {
  await browser.close();
}
