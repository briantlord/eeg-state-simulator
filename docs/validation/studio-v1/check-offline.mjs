/** Verify the release artifact with no dev server, network or imported DSP. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const app = new URL(process.env.EEGSIM_RELEASE_URL || '../../../prep/out/phase20/EEG-Simulator-0.50.0.html', import.meta.url);
assert.equal(app.protocol, 'file:');
const channel = process.env.EEGSIM_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined);
const browser = await chromium.launch({ channel });
try {
  const page = await browser.newPage({ offline: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  const el = id => page.locator('#' + id);
  const click = id => el(id).click();
  const ready = mode => page.locator('#' + mode + '-mode[aria-busy=false]:visible').waitFor();
  async function download(id) {
    const pending = page.waitForEvent('download');
    await click(id);
    return buffer(await (await pending).createReadStream());
  }
  const json = async id => JSON.parse((await download(id)).toString());
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const csv = async id => (await download(id)).toString().trimEnd().split('\n').map(row => row.split(','));
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} differs from ${b}`);
  await page.goto(app.href + '#lab');
  await ready('lab');
  await click('lab-ica');
  await ready('lab');
  await el('lab-ic-exclude-1').check();
  await ready('lab');
  const known = await download('lab-save');
  for (const stage of ['mixer', 'inspect', 'lab']) {
    await click('mode-' + stage);
    await ready(stage);
  }
  assert.equal(digest(await download('lab-save')), digest(known));
  const saved = await download('studio-save');
  await page.reload();
  await ready('lab');
  await el('studio-file').setInputFiles({ name: 'studio.json', mimeType: 'application/json', buffer: saved });
  await ready('mixer');
  await click('mx-process');
  await ready('lab');
  assert.equal(digest(await download('lab-save')), digest(known));

  await click('studio-gallery');
  await click('example-score');
  await ready('mixer');
  const original = await csv('mx-csv');
  assert.equal(original.length, 60 * 256 + 1);
  await click('mode-compare');
  await ready('compare');
  await el('cmp-b-threshold').fill('50');
  await el('cmp-b-threshold').blur();
  await ready('compare');
  await el('cmp-trials').fill('2');
  await el('cmp-sweep').selectOption('threshold');
  await el('cmp-values').fill('0,50,90');
  await click('cmp-run');
  await ready('compare');
  assert.equal((await csv('cmp-csv')).length, 7);
  await click('mode-export');
  const comparison = await json('out-save-comparison');
  assert.equal(comparison.benchmark.rows.length, 6);
  assert.equal(comparison.plan.b.threshold, 50);
  const events = await csv('out-save-events');
  assert.ok(events.some(row => row[0] === 'blink' && Number(row[3]) === 32 * 256));
  const [head, ...rows] = await csv('out-save-signals');
  assert.equal(head.length, 4 + 5 * 19);
  assert.equal(rows.length, 60 * 256);
  let common = 0, errA = 0, errB = 0, rejectedEnergy = 0, totalEnergy = 0;
  for (const [i, row] of rows.entries()) {
    assert.equal(Number(row[0]), i);
    assert.equal(Number(row[1]), i / 256);
    const keep = row[2] === '0' && row[3] === '0';
    if (keep) common++;
    for (let c = 0; c < 19; c++) {
      const energy = Number(row[c + 4]) ** 2;
      const target = Number(row[c + 23]);
      assert.equal(row[c + 42], original[i + 1][c + 2]);
      assert.equal(row[c + 61] === '', row[2] === '1');
      assert.equal(row[c + 80] === '', row[3] === '1');
      totalEnergy += energy;
      if (row[3] === '1') rejectedEnergy += energy;
      if (!keep) continue;
      errA += (Number(row[c + 61]) - target) ** 2;
      errB += (Number(row[c + 80]) - target) ** 2;
    }
  }
  assert.ok(common > 0 && common < rows.length);
  assert.equal(common, comparison.row.common);
  close(Math.sqrt(errA / (common * 19)), comparison.row.a.score.after);
  close(Math.sqrt(errB / (common * 19)), comparison.row.b.score.after);
  close(rejectedEnergy / totalEnergy, comparison.row.b.lostEnergy);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: browser.version(), sha256: digest(await readFile(app)),
    comparedLeadSamples: rows.length * 19, common, benchmarkRows: comparison.benchmark.rows.length,
    rejectedEnergyFraction: rejectedEnergy / totalEnergy, verifiedIcaRoundtrip: true }));
} finally {
  await browser.close();
}
