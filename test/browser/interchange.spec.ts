import { test, expect, type Page } from '@playwright/test';
import { buffer } from 'node:stream/consumers';
import { writeFile } from 'node:fs/promises';

async function ready(page: Page, mode: string) {
  const target = page.locator('#' + mode + '-mode');
  await expect(target).toBeVisible();
  await expect(target).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
}
async function save(page: Page, key: string) {
  const pending = page.waitForEvent('download');
  await page.locator('#' + key).click();
  return buffer(await (await pending).createReadStream());
}

test('immediate branch changes preserve the last Process and Compare edits', async ({ page }) => {
  await page.goto('/#lab');
  await ready(page, 'lab');
  await page.locator('#studio-fork').click();
  await ready(page, 'lab');
  const branch = page.locator('#studio-branch');
  await expect(branch).toHaveValue('1');
  // Dispatch both controls in the same turn, before the worker can reply.
  await page.evaluate(() => {
    const limit = document.querySelector<HTMLInputElement>('#lab-threshold')!;
    limit.value = '90';
    limit.dispatchEvent(new Event('input', { bubbles: true }));
    const select = document.querySelector<HTMLSelectElement>('#studio-branch')!;
    select.value = '0';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(branch).toHaveValue('0');
  await ready(page, 'lab');
  await branch.selectOption('1');
  await ready(page, 'lab');
  await expect(page.locator('#lab-threshold')).toHaveValue('90');
  await page.locator('#mode-compare').click();
  await ready(page, 'compare');
  await page.evaluate(() => {
    const limit = document.querySelector<HTMLInputElement>('#cmp-b-threshold')!;
    limit.value = '110';
    limit.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('#studio-fork')!.click();
  });
  await expect(branch).toHaveValue('2');
  await ready(page, 'compare');
  const project = JSON.parse((await save(page, 'studio-save')).toString());
  expect(project.branches.map((row: { b: { threshold: number } }) => row.b.threshold)).toEqual([0, 110, 110]);
});

test('portable package reopens offline data, damaged bytes never replace the current project', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await page.goto('/#mixer');
  await ready(page, 'mixer');
  await page.locator('#studio-gallery').click();
  await page.locator('#example-score').click();
  await ready(page, 'mixer');
  await page.locator('#mode-compare').click();
  await ready(page, 'compare');
  await page.locator('#cmp-marker').selectOption('8192');
  await expect(page.locator('#cmp-time')).toHaveText('32.000 s');
  await page.locator('#mode-export').click();
  const name = page.locator('#studio-name');
  await name.fill('Alpha\tstudy');
  await name.blur();
  await expect(name).toHaveValue('Alpha study');
  const before = await save(page, 'studio-save');
  const zip = await save(page, 'out-save-package');
  // Browser automation limits in-memory uploads to 50 MiB. Use the same
  // on-disk path as a user reopening a minute-long recording.
  const path = testInfo.outputPath('experiment.zip');
  await writeFile(path, zip);
  await page.reload();
  const file = page.locator('#studio-file');
  const status = page.locator('#studio-status');
  await file.setInputFiles(path);
  await expect(status).toContainText('Recording verified', { timeout: 60_000 });
  await ready(page, 'mixer');
  expect((await save(page, 'studio-save')).equals(before)).toBeTruthy();
  zip[100] = zip[100]! ^ 1;
  const broken = testInfo.outputPath('broken.zip');
  await writeFile(broken, zip);
  await file.setInputFiles(broken);
  await expect(status).toHaveAttribute('data-error', 'true', { timeout: 15_000 });
  expect((await save(page, 'studio-save')).equals(before)).toBeTruthy();
});

test('narrow Export view stays in bounds and a canceled package leaves the project editable', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#export');
  await expect(page.locator('#out-save-package')).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#out-save-package')!.click();
    document.querySelector<HTMLButtonElement>('#studio-stop')!.click();
  });
  await expect(page.locator('#studio-status')).toHaveText('File operation canceled.');
  await expect(page.locator('#studio-save')).toBeEnabled();
  await expect(page.locator('#studio-open')).toBeEnabled();
});
