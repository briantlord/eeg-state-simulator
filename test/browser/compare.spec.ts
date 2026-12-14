import { expect, test, type Page } from '@playwright/test';
import { buffer } from 'node:stream/consumers';

async function ready(page: Page) {
  await expect(page.locator('#compare-mode')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await expect(page.locator('#cmp-run')).toBeEnabled();
  await expect(page.locator('#cmp-status')).not.toHaveClass(/cp-warn/);
}
async function file(page: Page, selector: string) {
  const download = page.waitForEvent('download');
  await page.locator(selector).click();
  return buffer(await (await download).createReadStream());
}

test('compare shares the target, tracks lead and source, preserves B and never scores disjoint samples', async ({ page }) => {
  await page.goto('/#lab');
  await expect(page.locator('#lab-csv')).toBeEnabled();
  await page.locator('#lab-compare').click();
  await ready(page);
  await expect(page.locator('#cmp-a-notch')).toHaveText('60 Hz');
  await expect(page.locator('#cmp-b-notch')).toHaveValue('0');
  const errors = page.locator('#cmp-errors tr.cp-focus td');
  expect(parseFloat(await errors.first().innerText())).toBeLessThan(parseFloat(await errors.last().innerText()));
  await page.locator('#cmp-copy').click();
  await ready(page);
  expect(await errors.first().innerText()).toBe(await errors.last().innerText());
  await page.locator('#cmp-target').selectOption('neural');
  await ready(page);
  await page.locator('#mode-lab').click();
  await expect(page.locator('#lab-target')).toHaveValue('neural');
  await page.locator('#mode-compare').click();
  await ready(page);
  await expect(page.locator('#cmp-b-notch')).toHaveValue('60');
  await page.locator('#cmp-lead').selectOption({ label: 'O1' });
  await page.locator('#cmp-source').selectOption('theta');
  await page.locator('#cmp-band').selectOption('theta');
  await ready(page);
  await expect(page.locator('#cmp-focus')).toContainText('O1 · theta');
  await expect(page.locator('#cmp-errors')).toContainText('Theta change');
  await page.locator('#cmp-wave').press('Home');
  await expect(page.locator('#cmp-time')).toHaveText('0.000 s');
  await page.locator('#cmp-wave').press('Shift+ArrowRight');
  await expect(page.locator('#cmp-time')).toHaveText('1.000 s');
  await page.locator('#cmp-b-threshold').fill('1');
  await page.locator('#cmp-b-threshold').blur();
  await ready(page);
  await expect(page.locator('#cmp-note')).toContainText('No shared samples');
  await expect(errors).toHaveText(['—', '—']);
  await expect(page.locator('#cmp-v-b')).toHaveText('Rejected');
  await expect(page.locator('#cmp-coverage tr').first().locator('td')).toHaveText(['100.0%', '0.0%']);
});

test('desktop and narrow views share paired trial CSV, summary and comparison JSON', async ({ page }) => {
  await page.goto('/#compare');
  await ready(page);
  await page.locator('#studio-gallery').click();
  await page.locator('#example-motion').click();
  await ready(page);
  await expect(page.locator('#cmp-a-threshold')).toHaveText('90');
  await page.locator('#cmp-sweep').selectOption('threshold');
  await page.locator('#cmp-trials').fill('2');
  await page.locator('#cmp-values').fill('0, 30, 90');
  await page.locator('#cmp-run').click();
  await ready(page);
  await expect(page.locator('#cmp-summary tr')).toHaveCount(3);
  await expect(page.locator('#cmp-pair option')).toHaveCount(6);
  await page.locator('#cmp-pair').selectOption('1');
  await expect(page.locator('#cmp-readout')).toContainText('residual');
  const csv = (await file(page, '#cmp-csv')).toString().trim().split('\n');
  expect(csv.length).toBe(7);
  const head = csv[0]!.split(',');
  const table = csv.slice(1).map(line => Object.fromEntries(line.split(',').map((v, i) => [head[i], v])));
  expect(table.map(r => Number(r.value))).toEqual([0, 30, 90, 0, 30, 90]);
  expect(Number(table[3]!.seed)).toBe(Number(table[0]!.seed) + 1);
  for (const r of table) {
    expect(r.A_output_error_uV).toBe(r.B_output_error_uV);
    expect(Number(r.shared_samples)).toBeLessThanOrEqual(Math.min(Number(r.A_retained_samples), Number(r.B_retained_samples)));
  }
  await page.setViewportSize({ width: 375, height: 820 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.locator('#mode-export').click();
  const report = JSON.parse((await file(page, '#out-save-comparison')).toString());
  expect(report.benchmark.rows).toHaveLength(6);
  expect(report.benchmark.rows[1].common).toBe(Number(table[1]!.shared_samples));
  await page.locator('#mode-compare').click();
  await ready(page);
  await expect(page.locator('#cmp-summary tr')).toHaveCount(3);
  await page.locator('#cmp-values').fill('30, 30');
  await page.locator('#cmp-run').click();
  await expect(page.locator('#cmp-message')).toContainText('distinct');
  await expect(page.locator('#cmp-csv')).toBeDisabled();
});

test('ICA exclusions need a rank rule across fits and benchmark cancellation preserves the first pair', async ({ page }) => {
  await page.goto('/#compare');
  await ready(page);
  await page.locator('#cmp-copy').click();
  await ready(page);
  await page.locator('#cmp-b-ica').check();
  await ready(page);
  await page.locator('#cmp-ic-1').check();
  await ready(page);
  const first = await page.locator('#cmp-errors').innerText();
  await page.locator('#cmp-run').click();
  await expect(page.locator('#cmp-message')).toContainText('Confirm the ICA rank rule');
  await page.locator('#cmp-rank').check();
  await page.evaluate(() => {
    document.getElementById('cmp-run')!.click();
    document.getElementById('cmp-stop')!.click();
  });
  await expect(page.locator('#cmp-message')).toContainText('canceled');
  await expect(page.locator('#cmp-csv')).toBeDisabled();
  await expect(page.locator('#cmp-ic-1')).toBeChecked();
  expect(await page.locator('#cmp-errors').innerText()).toBe(first);
  await page.locator('#cmp-b-highpass').selectOption('1');
  await ready(page);
  await expect(page.locator('#cmp-ic-1')).not.toBeChecked();
  await expect(page.locator('#cmp-consent')).toBeHidden();
});
