import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { expect, test, type Page } from '@playwright/test';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const errors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
  await page.goto('/');
  await page.locator('#mode-fixed').click();
  await expect(page.locator('#live-mode')).toBeHidden();
  await expect(page.locator('#fixed-mode')).toBeVisible();
  await page.locator('#fixed-duration').selectOption('120');
});

test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

async function settled(page: Page, count = 1) {
  const mode = page.locator('#fixed-mode');
  await expect(mode).toHaveAttribute('data-busy', 'false', { timeout: 20_000 });
  await expect(mode).toHaveAttribute('data-generations', String(count));
  await expect(mode).toHaveAttribute('data-record-id', /^[a-f0-9]{64}$/);
  await expect(page.locator('#fixed-results')).toBeVisible();
  return (await mode.getAttribute('data-record-id'))!;
}

// Submit without yielding between edits so delayed worker replies can race.
async function change(page: Page, edits: [string, string][]) {
  await page.evaluate(pairs => {
    for (const [id, value] of pairs) {
      const control = document.getElementById('fixed-' + id) as HTMLInputElement | HTMLSelectElement;
      control.value = value;
      control.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, edits);
}

async function download(page: Page, id: string) {
  const pending = page.waitForEvent('download');
  await page.locator('#fixed-' + id).click();
  return buffer(await (await pending).createReadStream());
}

test('the fixed sample interval survives scrubbing, hiding truth and visiting the live preview', async ({ page }) => {
  await page.locator('#fixed-seed').fill('17');
  await page.locator('#fixed-generate').click();
  const identity = await settled(page);
  await change(page, [['start', '30'], ['end', '90']]);
  expect(await settled(page)).toBe(identity);
  const results = page.locator('#fixed-results');
  await expect(results).toHaveAttribute('data-start', String(30 * 256));
  await expect(results).toHaveAttribute('data-end', String(90 * 256));
  const plot = async (id: string) => {
    const url = await page.locator('#fixed-' + id).evaluate(c => (c as HTMLCanvasElement).toDataURL());
    return digest(Buffer.from(url));
  };
  const traces = await plot('traces');
  const spectrum = await plot('spectrum');
  const cursor = page.locator('#fixed-cursor');
  await cursor.press('Home');
  await cursor.press('ArrowRight');
  await expect(cursor).toHaveValue(String(30 * 256 + 1));
  expect(await plot('traces')).not.toBe(traces);
  expect(await plot('spectrum')).toBe(spectrum);
  await page.locator('#fixed-reveal').uncheck();
  await expect(page.locator('#fixed-truth')).toBeHidden();
  await page.locator('#mode-live').click();
  await expect(page.locator('#live-mode')).toBeVisible();
  await expect(page.locator('#fixed-mode')).toBeHidden();
  await page.locator('#mode-fixed').click();
  expect(await settled(page)).toBe(identity);
  await expect(cursor).toHaveValue(String(30 * 256 + 1));
  await expect(page.locator('#fixed-truth')).toBeHidden();
  await page.locator('#fixed-reveal').check();
  await expect(page.locator('#fixed-truth')).toBeVisible();

  await page.locator('#fixed-edit').click();
  await page.locator('#fixed-seed').fill('18');
  await page.locator('#fixed-generate').click();
  expect(await settled(page, 2)).not.toBe(identity);
});

test('unsupported filters hide old results and all downloads identify the final matched samples', async ({ page }) => {
  await page.locator('#fixed-generate').click();
  const identity = await settled(page);
  await change(page, [['hp-b', '0.005']]);
  await expect(page.locator('#fixed-mode')).toHaveAttribute('data-busy', 'false', { timeout: 15_000 });
  await expect(page.locator('#fixed-results')).toBeHidden();
  await expect(page.locator('#fixed-status')).not.toBeEmpty();
  await change(page, [
    ['hp-b', '0.5'], ['reference', 'average'], ['channel', 'Pz'], ['start', '32'],
    ['hp-a', '0.1'], ['hp-b', '0.1'], ['end', '88'], ['reference', 'as-generated'],
  ]);
  expect(await settled(page)).toBe(identity);

  const report = JSON.parse((await download(page, 'json')).toString('utf8'));
  const csv = (await download(page, 'csv')).toString('utf8');
  const raw = await download(page, 'raw');
  const { fs, channelOrder, sampleCount } = report.recording;
  expect(fs).toBe(256);
  expect(sampleCount).toBe(120 * fs);
  expect(channelOrder).toHaveLength(21);
  expect(raw.length).toBe(21 * sampleCount * 8);
  expect(digest(raw)).toBe(identity);
  expect(report.recording.rawSha256).toBe(identity);
  const start = 32 * fs;
  const end = 88 * fs;
  expect(report.spec).toMatchObject({
    start, end, reference: 'as-generated', channel: 'Pz', highpassA: 0.1, highpassB: 0.1,
  });
  expect(report.interval).toMatchObject({ start, end, sampleCount: end - start });
  const lead = channelOrder.indexOf('Pz');
  expect(lead).toBeGreaterThanOrEqual(0);
  const offset = lead * sampleCount;
  const selected = raw.subarray((offset + start) * 8, (offset + end) * 8);
  expect(digest(selected)).toBe(report.rawSha256);

  const rows = csv.trimEnd().split(/\r?\n/);
  expect(rows.shift()).toBe('sample,time_s,raw_uv,a_uv,b_uv,belt_au,phase_rad');
  expect(rows).toHaveLength(end - start);
  const filtered = Buffer.alloc(rows.length * 8);
  for (const [i, row] of rows.entries()) {
    const [sample, time, voltage, a, b, belt, phase] = row.split(',').map(Number);
    if (sample !== start + i || time !== sample / fs || voltage !== selected.readDoubleLE(8 * i) ||
        a !== b || !Number.isFinite(a) || !Number.isFinite(belt) || !Number.isFinite(phase)) {
      throw new Error('Mismatched downloaded sample at row ' + i);
    }
    filtered.writeDoubleLE(a!, i * 8);
  }
  expect(digest(filtered)).toBe(report.a.sha256);
  expect(report.b.sha256).toBe(report.a.sha256);
  expect(report.b.recoveredUv).toBe(report.a.recoveredUv);
});

test('canceling a long synthesis leaves setup usable for a different record', async ({ page }) => {
  await page.locator('#fixed-duration').selectOption('600');
  await page.locator('#fixed-generate').click();
  await expect(page.locator('#fixed-mode')).toHaveAttribute('data-busy', 'true');
  await page.locator('#fixed-cancel').click();
  await expect(page.locator('#fixed-results')).toBeHidden();
  await expect(page.locator('#fixed-mode')).toHaveAttribute('data-busy', 'false');
  await page.locator('#fixed-duration').selectOption('120');
  await page.locator('#fixed-state').selectOption('n2');
  await page.locator('#fixed-seed').fill('0');
  await page.locator('#fixed-generate').click();
  await settled(page);
  const report = JSON.parse((await download(page, 'json')).toString('utf8'));
  expect(report.recording.recipe).toMatchObject({ durationS: 120, state: 'n2', seed: 0 });
});

test('replay restores the exact interval, rejects changed measurements and leaves the current record intact', async ({ page }) => {
  await page.locator('#fixed-state').selectOption('n3');
  await page.locator('#fixed-model').selectOption('individual-v8');
  await page.locator('#fixed-participant').fill('0');
  await page.locator('#fixed-generate').click();
  const id = await settled(page);
  await change(page, [['channel', 'Pz'], ['reference', 'average'], ['start', '10'], ['end', '100']]);
  await settled(page);
  const report = await download(page, 'json');
  const replay = async (bytes: Buffer) => {
    await page.locator('#fixed-file').setInputFiles({ name: 'pair.json', mimeType: 'application/json', buffer: bytes });
  };
  await page.reload();
  await page.locator('#mode-fixed').click();
  await replay(report);
  expect(await settled(page)).toBe(id);
  await expect(page.locator('#fixed-verified')).toBeVisible();
  await expect(page.locator('#fixed-channel')).toHaveValue('Pz');
  await expect(page.locator('#fixed-start')).toHaveValue('10');
  await expect(page.locator('#fixed-end')).toHaveValue('100');
  expect((await download(page, 'json')).equals(report)).toBe(true);
  await page.locator('#fixed-edit').click();
  const altered = JSON.parse(report.toString('utf8'));
  altered.a.recoveredUv += 1;
  await replay(Buffer.from(JSON.stringify(altered)));
  await expect(page.locator('#fixed-status')).toContainText('Exact replay failed', { timeout: 20_000 });
  await page.locator('#fixed-back').click();
  expect(await settled(page)).toBe(id);
  expect((await download(page, 'json')).equals(report)).toBe(true);
});
