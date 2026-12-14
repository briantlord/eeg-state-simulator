import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { expect, test, type Page } from '@playwright/test';

async function settled(page: Page) {
  await expect(page.locator('#mx-csv')).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator('#mixer-mode')).toHaveAttribute('aria-busy', 'false');
}

async function download(page: Page, key: string) {
  await settled(page);
  const pending = page.waitForEvent('download');
  await page.locator('#mx-' + key).click();
  return buffer(await (await pending).createReadStream());
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

test.beforeEach(async ({ page }) => {
  await page.goto('/#mixer');
  await settled(page);
  await page.locator('#mx-artifacts').click();
  await settled(page);
});

test('preview and bypass preserve edited EEG and saved artifact settings replay exactly', async ({ page }) => {
  await page.locator('#mx-neural').click();
  await page.locator('#mx-dial-hz').fill('11.5');
  const edited = hash(await download(page, 'csv'));
  await page.locator('#mx-artifacts').click();
  const markers = page.locator('#mx-markers button');
  await expect(markers).toHaveCount(6);
  await expect(page.locator('#mx-timeline-label')).toContainText('Preview only');
  await expect(page.locator('#mx-events-csv')).toBeDisabled();
  expect(hash(await download(page, 'csv'))).toBe(edited);
  await page.locator('#mx-enable').click();
  await page.locator('#mx-dial-rate').fill('16');
  await settled(page);
  await expect(markers).toHaveCount(8);
  await markers.first().press('End');
  await expect(markers.last()).toBeFocused();
  expect(Number(await page.locator('#mx-scrub').inputValue())).toBeGreaterThan(0);
  const expected = await markers.evaluateAll(nodes => nodes.map(n => Number(n.getAttribute('data-start'))));
  const events = await download(page, 'events-csv');
  expect(events.toString().trim().split('\n').slice(1).map(row => Number(row.split(',')[3]))).toEqual(expected);
  const noisy = hash(await download(page, 'csv'));
  expect(noisy).not.toBe(edited);
  const saved = await download(page, 'save');
  await page.locator('#mx-bypass').click();
  expect(hash(await download(page, 'csv'))).toBe(edited);
  await expect(page.locator('#mx-events-csv')).toBeDisabled();
  await page.locator('#mx-bypass').click();
  expect(hash(await download(page, 'csv'))).toBe(noisy);
  await page.locator('#mx-artifact-seed').fill('77');
  await page.locator('#mx-artifact-seed').press('Enter');
  expect(hash(await download(page, 'events-csv'))).not.toBe(hash(events));
  await page.locator('#mx-reset-artifacts').click();
  expect(hash(await download(page, 'csv'))).toBe(edited);
  await page.locator('#mx-file').setInputFiles({ name: 'recipe.json', mimeType: 'application/json', buffer: saved });
  await expect(page.locator('#mx-dial-rate')).toHaveValue('16');
  expect(hash(await download(page, 'csv'))).toBe(noisy);
  expect(hash(await download(page, 'events-csv'))).toBe(hash(events));
});

test('mastoid pickup is only visible with the corresponding derivations', async ({ page }) => {
  await page.locator('#mx-pick-pop').click();
  await page.locator('#mx-dial-lead').selectOption({ label: 'A1' });
  await page.locator('#mx-enable').click();
  await settled(page);
  const value = page.locator('#mx-rms-source');
  const linked = Number(await value.innerText());
  expect(linked).toBeGreaterThan(0);
  await page.locator('#mx-reference').selectOption('average');
  await settled(page);
  await expect(value).toHaveText('0.00');
  await expect(page.locator('#mx-field-note')).toContainText('excludes');
  await page.locator('#mx-reference').selectOption('contralateral');
  await settled(page);
  await page.locator('[data-lead="F3"]').click();
  await expect(value).toHaveText('0.00');
  await page.locator('[data-lead="F4"]').click();
  expect(Math.abs(Number(await value.innerText()) - linked * 2)).toBeLessThan(0.02);
  const rows = (await download(page, 'events-csv')).toString().trim().split('\n').slice(1);
  expect(rows.every(row => row.startsWith('pop,event,A1,'))).toBeTruthy();
});

test('all eight artifacts can coexist and only contributing events are exported', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  for (const id of ['blink','saccade','emg','ecg','pop','drift','contact','mains']) {
    await page.locator('#mx-mute-' + id).click();
    await settled(page);
    await expect(page.locator('#mx-timeline-label')).toContainText('In mix');
  }
  await page.locator('#mx-dial-hz').selectOption('50');
  await page.locator('#mx-dial-harmonic').fill('30');
  await settled(page);
  await expect(page.locator('#mx-count')).toHaveText('8');
  await expect(page.locator('#mx-psd')).toHaveAttribute('data-max-hz', '125');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  const rows = (await download(page, 'events-csv')).toString().trim().split('\n').slice(1);
  expect(new Set(rows.map(row => row.split(',')[0])).size).toBe(8);
  expect(rows.filter(row => row.includes(',continuous,')).length).toBe(3);
  const ecg = rows.filter(row => row.startsWith('ecg,'));
  expect(ecg.filter(row => row.includes(',r_peak,')).length).toBeGreaterThan(5);
  await page.locator('#mx-solo-ecg').click();
  const only = (await download(page, 'events-csv')).toString().trim().split('\n').slice(1);
  expect(only).toEqual(ecg);
  await page.locator('#mx-neural').click();
  await page.locator('#mx-clear').click();
  await settled(page);
  await expect(page.locator('#mx-timeline')).toBeHidden();
  await expect(page.locator('#mx-psd')).toHaveAttribute('data-max-hz', '125');
  await page.locator('#mx-bypass').click();
  await settled(page);
  await expect(page.locator('#mx-psd')).toHaveAttribute('data-max-hz', '40');
});
