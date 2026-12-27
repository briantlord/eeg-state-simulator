import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('Phase 12 compares matched profiles and reports paired uncertainty offline', async ({ page }) => {
  const archive = resolve('docs/validation/pooled-v9');
  const read = (name: string) => JSON.parse(readFileSync(resolve(archive, name + '.json'), 'utf8'));
  const { summary, checks } = read('comparison');
  const records = read('records').records;
  const fmt = (n: number) => n.toFixed(3).replace('-', '−');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('External request');
  });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(resolve(archive, 'Pooled-Comparison.html')).href);
  await page.locator('#score').click();
  await expect(page.locator('#screens li b')).toHaveText(Object.values(checks).map(ok => ok ? 'Pass' : 'Miss'));
  await page.locator('#score').click();
  const nights = page.locator('#nights circle');
  await expect(nights).toHaveCount(summary.profiles);
  await expect(page.locator('#regions circle')).toHaveCount(summary.profiles);
  await expect(page.locator('#models [aria-pressed="true"]')).toHaveAttribute('data-arm', 'pooled-v9');
  const id = (await nights.last().getAttribute('data-id'))!;
  await nights.last().click();
  await expect(page.locator('#participant')).toHaveValue(id);
  await page.locator('#uncertainty summary').click();
  await page.locator('#records summary').click();
  await expect(page.locator('#records tbody tr')).toHaveCount(records.length);
  const record = records.find((row: { participantSeed: number }) => String(row.participantSeed) === id);
  for (const arm of ['adaptive-v7', 'individual-v8', 'common-only', 'pooled-v9']) {
    await page.locator(`#models [data-arm="${arm}"]`).click();
    await expect(page.locator(`circle.picked[data-id="${id}"]`)).toHaveCount(2);
    await expect(page.locator('#corr')).toHaveText('r = ' + fmt(summary.arms[arm].correlation));
    await expect(page.locator('#records tr.active')).toHaveCount(2);
    await expect(page.locator('#records tr.active').filter({ hasText: String(record.seed) }))
      .toContainText(fmt(record.arms[arm].metrics.frontal_sigma_uv2));
    for (const index of [0, 1, 2]) {
      await page.locator('#metric').selectOption(String(index));
      await expect(page.locator('#rho')).toHaveText('ρ = ' + fmt(summary.arms[arm].ranks[index]));
      const delta = summary.differences['individual-v8'].ranks[index];
      await expect(page.locator('#intervals tr').filter({ hasText: 'Individual v8' }))
        .toContainText(fmt(delta.estimate) + ' [' + delta.interval.map(fmt).join(', ') + ']');
    }
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await page.locator('#participant').selectOption('');
  await expect(page.locator('circle.picked')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/NaN|Infinity|undefined/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
