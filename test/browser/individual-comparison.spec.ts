import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('the Phase 7 comparison opens offline and recomputes its five views', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('External request');
  });
  const file = resolve('docs/validation/0.18.0/Individual-Comparison.html');
  await page.goto(pathToFileURL(file).href);
  const result = page.locator('#result');
  await expect(result.locator('circle')).toHaveCount(6 + 40 + 40);
  await page.locator('#metric').selectOption('posterior_sigma_uv2');
  await page.locator('#sample').selectOption('contiguous');
  await page.locator('#against').selectOption('common');
  await expect(result.locator('circle')).toHaveCount(3 + 40 + 40);
  await result.locator('summary').click();
  await expect(result.locator('details tbody tr')).toHaveCount(83);
  await page.getByRole('button', { name: 'Regional balance' }).click();
  await expect(result).toContainText('Frontal gain vs frontal power');
  await page.getByRole('button', { name: 'Wave direction' }).click();
  await page.locator('#probe').selectOption('lateral_score');
  await expect(result).toContainText('10 of 10');
  await expect(result.locator('circle')).toHaveCount(20);
  await page.getByRole('button', { name: 'Covariance' }).click();
  await page.locator('#band').selectOption('sigma');
  await page.locator('#mode').selectOption('residual');
  const cells = result.locator('.cell');
  await expect(cells).toHaveCount(3 * 19 * 19);
  await cells.first().hover();
  await expect(page.locator('#cursor')).toHaveText((await cells.first().getAttribute('data-info'))!);
  await page.getByRole('button', { name: 'Slow waves' }).click();
  await page.locator('#profile').selectOption('prototype');
  await expect(result).toContainText('985 screened epochs');
  await page.setViewportSize({ width: 375, height: 900 });
  for (const button of await page.locator('nav button').all()) {
    await button.click();
    await expect(result).not.toContainText(/NaN|Infinity|undefined/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  expect(errors).toEqual([]);
});
