import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { expect, test, type Page } from '@playwright/test';

async function settled(page: Page) {
  await expect(page.locator('#mx-csv')).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator('#mixer-mode')).toHaveAttribute('aria-busy', 'false');
}

async function download(page: Page, id: string) {
  const pending = page.waitForEvent('download');
  await page.locator(id).click();
  return buffer(await (await pending).createReadStream());
}

const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const trace = async (page: Page) =>
  digest(await page.locator('#mx-trace').evaluate(c => (c as HTMLCanvasElement).toDataURL()));

test.beforeEach(async ({ page }) => {
  await page.goto('/#mixer');
  await expect(page.locator('#mode-mixer')).toHaveAttribute('aria-pressed', 'true');
  await settled(page);
});

test('gain, solo, mute and adding a new source leave the original intact', async ({ page }) => {
  const original = await trace(page);
  const mix = page.locator('#mx-rms-mix');
  const source = page.locator('#mx-rms-source');
  const initial = Number(await source.innerText());
  expect(initial).toBeGreaterThan(0);
  await expect(mix).toHaveText(await page.locator('#mx-rms-original').innerText());
  await page.locator('#mx-gain-alpha').fill('2');
  await page.locator('#mx-solo-alpha').click();
  await settled(page);
  expect(Math.abs(Number(await source.innerText()) - 2 * initial)).toBeLessThan(0.02);
  await expect(mix).toHaveText(await source.innerText());
  expect(await trace(page)).not.toBe(original);
  await page.locator('#mx-original').click();
  expect(await trace(page)).toBe(original);
  await page.locator('#mx-mix').click();
  await page.locator('#mx-mute-alpha').click();
  await settled(page);
  await expect(page.locator('#mx-solo-alpha')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#mx-status')).toContainText('outside the mix');
  await page.locator('#mx-reset-alpha').click();
  await settled(page);
  expect(await trace(page)).toBe(original);
  await page.locator('#mx-pick-beta').click();
  await expect(page.locator('#mx-enable')).toHaveText('Unmute');
  await page.locator('#mx-enable').click();
  await settled(page);
  expect(await trace(page)).not.toBe(original);
  await page.locator('#mx-reset').click();
  await settled(page);
  expect(await trace(page)).toBe(original);
});

test('a preset restores the same 19-channel mix and a bad preset leaves it unchanged', async ({ page }) => {
  await page.locator('#mx-reference').selectOption('average');
  await page.locator('#mx-dial-hz').fill('12.5');
  await settled(page);
  const preset = await download(page, '#mx-save');
  expect(JSON.parse(preset.toString())).toMatchObject({
    reference: 'average', strips: { alpha: { params: { hz: 12.5 } } },
  });
  const csv = await download(page, '#mx-csv');
  const rows = csv.toString().trimEnd().split('\n');
  expect(rows).toHaveLength(30 * 256 + 1);
  expect(rows[0]).toMatch(/^sample,time_s,Fp1_uV,Fp2_uV,.*O2_uV$/);
  const last = rows.at(-1)!.split(',').map(Number);
  expect(last).toHaveLength(21);
  expect(last.slice(0, 2)).toEqual([7679, 7679 / 256]);
  expect(last.slice(2).reduce((sum, v) => sum + v, 0)).toBeCloseTo(0, 8);
  await page.locator('#mx-reset').click();
  await settled(page);
  expect(digest(await download(page, '#mx-csv'))).not.toBe(digest(csv));
  const open = async (data: Buffer) => {
    const pending = page.waitForEvent('filechooser');
    await page.locator('#mx-open').click();
    await (await pending).setFiles({ name: 'preset.json', mimeType: 'application/json', buffer: data });
  };
  await open(preset);
  await expect(page.locator('#mx-dial-hz')).toHaveValue('12.5');
  await settled(page);
  expect(digest(await download(page, '#mx-csv'))).toBe(digest(csv));
  await open(Buffer.from('{}'));
  await expect(page.locator('#mx-status')).toHaveClass(/mx-error/);
  expect(digest(await download(page, '#mx-save'))).toBe(digest(preset));
});

test('only the last edit survives worker cancellation and playback pauses on exit', async ({ page }) => {
  await page.evaluate(() => {
    const state = document.querySelector<HTMLSelectElement>('#mx-state')!;
    for (const value of ['n3', 'rem', 'n2']) {
      state.value = value;
      state.dispatchEvent(new Event('change'));
    }
    const density = document.querySelector<HTMLInputElement>('#mx-dial-density')!;
    density.value = '8';
    density.dispatchEvent(new Event('input'));
    document.querySelector<HTMLButtonElement>('#mode-fixed')!.click();
  });
  await expect(page.locator('#mixer-mode')).toBeHidden();
  await page.locator('#mode-mixer').click();
  await settled(page);
  await expect(page.locator('#mx-state')).toHaveValue('n2');
  await expect(page.locator('#mx-next')).toContainText('4 in 30 s');
  await page.locator('#mx-play').click();
  await expect(page.locator('#mx-scrub')).not.toHaveValue('0');
  await page.locator('#mode-live').click();
  await page.locator('#mode-mixer').click();
  await expect(page.locator('#mx-play')).toHaveText('Play');
  await expect(page.locator('#mx-dial-density')).toHaveValue('8');
});

test('narrow layout keeps scalp selection linked to the trace and spectrum', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const head = page.locator('#mx-map');
  await head.locator('[data-lead="Cz"]').click();
  await expect(page.locator('#mx-lead')).toContainText('Cz');
  const cz = await trace(page);
  await page.keyboard.press('ArrowRight');
  await expect(head.locator('[data-lead="C4"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#mx-at')).toContainText('C4');
  await expect(page.locator('#mx-lead')).toContainText('C4');
  expect(await trace(page)).not.toBe(cz);
  const range = head.locator('.mx-max');
  const initial = await range.innerText();
  await page.locator('#mx-lock').check();
  await page.locator('#mx-gain-alpha').fill('0');
  await settled(page);
  await expect(page.locator('#mx-rms-source')).toHaveText('0.00');
  await expect(range).toHaveText(initial);
  await page.locator('#mx-lock').uncheck();
  await expect(range).toHaveText(/^0 /);
  await page.locator('#mx-field').selectOption('mix');
  await expect(range).not.toHaveText(/^0 /);
  await expect(page.locator('#mx-at')).toContainText(await page.locator('#mx-rms-mix').innerText());
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
