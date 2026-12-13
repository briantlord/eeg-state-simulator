import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

test('Phase 13 links paired sigma contrasts, night values and signed components offline', async ({ page }) => {
  const folder = resolve('docs/validation/sigma-v1');
  const { summary, nights, meanSensitivity } = JSON.parse(readFileSync(resolve(folder, 'comparison.json'), 'utf8'));
  const fmt = (x: number) => x.toFixed(3).replace('-', '−');
  const pct = (x: number) => (x * 100).toFixed(1).replace('-', '−') + '%';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(resolve(folder, 'Sigma-Comparison.html')).href);
  const points = page.locator('#nights circle');
  await expect(points).toHaveCount(summary.profiles);
  await expect(page.locator('#summary tbody tr')).toHaveCount(Object.keys(summary.conditions).length);
  const id = (await points.nth(1).getAttribute('data-id'))!;
  await points.nth(1).dispatchEvent('click');
  await expect(page.locator('#participant')).toHaveValue(id);
  const pair = nights.filter((r: { participantSeed: number }) => r.participantSeed === Number(id));
  for (const lead of [0, 1]) {
    await page.locator('#leads button').nth(lead).click();
    await page.locator('#measure button').nth(lead).click();
    for (const key of Object.keys(summary.conditions)) {
      const arm = summary.conditions[key];
      await page.locator('#effects #' + key).click();
      await expect(page.locator('#condition')).toHaveValue(key);
      await expect(page.locator('#rho')).toHaveText('ρ = ' + fmt(arm.rho[lead]));
      await expect(page.locator('#change')).toContainText(fmt(arm.change[lead]));
      await expect(page.locator('circle.picked')).toHaveAttribute('data-id', id);
      for (const night of pair) {
        await expect(page.locator('#readout')).toContainText(fmt(night.conditions[key][lead]));
      }
      const delta = (lead === 0 ? arm.deltaRho : arm.deltaChange)[lead];
      await expect(page.locator('#summary tr.active')).toContainText(
        fmt(delta.estimate) + ' [' + delta.interval.map(fmt).join(', ') + ']');
    }
    for (const [index, key] of ['background', 'spindles', 'other', 'spindleCross', 'otherCross'].entries()) {
      const share = page.locator('#shares tbody tr').nth(index).locator('td');
      await expect(share.first()).toContainText(pct(summary.shares[key][lead].estimate));
      await expect(share.last()).toHaveText(pct(meanSensitivity.shares[key][lead].estimate));
      const row = page.locator('#parts tbody tr').nth(index);
      for (const i of [0, 1]) await expect(row.locator('td').nth(i)).toContainText(fmt(pair[i].components[key][lead]));
    }
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await page.locator('#condition').selectOption('full');
  await page.locator('#participant').selectOption(String(nights[0].participantSeed));
  await expect(page.locator('#counts')).toContainText(String(nights[0].seed));
  await expect(page.locator('#full')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('main')).not.toContainText(/NaN|Infinity|undefined/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
