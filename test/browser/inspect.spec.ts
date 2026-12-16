import { buffer } from 'node:stream/consumers';
import { expect, test, type Page } from '@playwright/test';

async function download(page: Page, selector: string) {
  const pending = page.waitForEvent('download');
  await page.locator(selector).click();
  return (await buffer(await (await pending).createReadStream())).toString();
}
async function rendered(page: Page) {
  await expect(page.locator('#inspect-mode')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await expect(page.locator('#inspect-plots')).toBeVisible();
}

test('spindle navigation follows the audible mix across source changes and mute', async ({ page }) => {
  await page.goto('/');
  await page.locator('#studio-gallery').click();
  await page.locator('#example-spindle').click();
  await rendered(page);
  const options = page.locator('#inspect-event option').filter({ hasText: 'Spindle onset' });
  const onsets = () => options.evaluateAll(items => items.map(item => (item as HTMLOptionElement).value));
  const expected = await onsets();
  expect(expected).toHaveLength(12);
  for (const track of ['theta', 'blink']) {
    await page.locator('#inspect-track').selectOption(track);
    await rendered(page);
    expect(await onsets()).toEqual(expected);
    await page.locator('#inspect-event').selectOption(expected[1]!);
    await expect(page.locator('#inspect-trace')).toHaveAttribute('aria-valuenow', expected[1]!);
    await expect(page.locator('#inspect-at')).toContainText('Spindle onset');
  }
  await page.locator('#mode-mixer').click();
  await page.locator('#mx-mute-spindles').click();
  await page.locator('#mode-inspect').click();
  await rendered(page);
  await expect(options).toHaveCount(0);
});

test('Inspect links waveform, scalp lead, numerical samples and spectra without editing the recipe', async ({ page }) => {
  await page.goto('/#mixer');
  await expect(page.locator('#mx-csv')).toBeEnabled({ timeout: 20_000 });
  await page.locator('#mx-artifacts').click();
  await page.locator('#mx-enable').click();
  await expect(page.locator('#mx-csv')).toBeEnabled();
  const recipe = await download(page, '#mx-save');
  const csv = await download(page, '#mx-csv');
  const first = csv.split('\n')[1]!.split(',');
  await page.locator('#mode-inspect').click();
  await rendered(page);
  await page.locator('#inspect-trace').press('Home');
  await expect(page.locator('#inspect-value-mix')).toHaveText(Number(first[2]).toFixed(2) + ' µV');
  await page.locator('[data-inspect-lead="Fp2"]').click();
  await expect(page.locator('#inspect-channel')).toHaveText('Fp2');
  await expect(page.locator('#inspect-value-mix')).toHaveText(Number(first[3]).toFixed(2) + ' µV');
  await page.locator('#inspect-trace').press('ArrowUp');
  await expect(page.locator('#inspect-lead')).toHaveValue('0');
  await page.locator('#inspect-trace').press('ArrowRight');
  await expect(page.locator('#inspect-trace')).toHaveAttribute('aria-valuenow', '1');
  await page.locator('#inspect-track').selectOption('blink');
  await rendered(page);
  await expect(page.locator('#inspect-source')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#inspect-spectrum')).toHaveAttribute('data-max-hz', '125');
  await page.locator('#inspect-interval').selectOption('full');
  await expect(page.locator('#inspect-field')).toContainText('30 s');
  expect(parseFloat(await page.locator('#inspect-rms-source').innerText())).toBeGreaterThan(0);
  await page.locator('#inspect-original').click();
  await expect(page.locator('#inspect-title')).toContainText('Original');
  await page.locator('#mode-mixer').click();
  expect(await download(page, '#mx-save')).toEqual(recipe);
});

test('Inspect honors late annotations, rejects stale replies and resizes on narrow screens', async ({ page }) => {
  await page.goto('/#mixer');
  await expect(page.locator('#mx-csv')).toBeEnabled({ timeout: 20_000 });
  const recipe = JSON.parse(await download(page, '#mx-save'));
  const n = 60 * 256;
  recipe.timeline = { seconds: 60, clips: [], markers: [{ sample: n - 1, label: 'Late <b>marker</b>' }] };
  await page.locator('#mx-file').setInputFiles({
    name: 'long.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(recipe)),
  });
  await expect(page.locator('#mx-marker')).toBeVisible({ timeout: 20_000 });
  await page.setViewportSize({ width: 375, height: 820 });
  await page.locator('#mode-inspect').click();
  await rendered(page);
  await page.locator('#inspect-event').selectOption(String(n - 1));
  await expect(page.locator('#inspect-trace')).toHaveAttribute('aria-valuenow', String(n - 1));
  await expect(page.locator('#inspect-read')).toContainText('59.996 s');
  await expect(page.locator('#inspect-at')).toContainText('Late <b>marker</b>');
  await page.locator('#inspect-window').selectOption('60');
  await expect(page.locator('#inspect-scrub')).toBeDisabled();
  await page.evaluate(() => {
    const track = document.querySelector<HTMLSelectElement>('#inspect-track')!;
    for (const value of ['alpha', 'theta', 'emg']) {
      track.value = value;
      track.dispatchEvent(new Event('change'));
    }
  });
  await rendered(page);
  await expect(page.locator('#inspect-title')).toContainText('Muscle');
  await expect(page.locator('#inspect-status')).toContainText('Preview only');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
