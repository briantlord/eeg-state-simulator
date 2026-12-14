import { test, expect, type Page } from '@playwright/test';
import { buffer } from 'node:stream/consumers';

async function download(page: Page, selector: string) {
  const done = page.waitForEvent('download');
  await page.locator(selector).click();
  return buffer(await (await done).createReadStream());
}
async function idle(page: Page, mode: string) {
  const host = page.locator('#' + mode + '-mode');
  await expect(host).toBeVisible();
  await expect(host).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
}
test('passive navigation preserves the blink recording, exclusions, same lead and error', async ({ page }) => {
  await page.goto('/#lab');
  await idle(page, 'lab');
  await page.locator('#lab-lead').selectOption('3');
  await page.locator('#lab-ica').click();
  await idle(page, 'lab');
  await page.locator('#lab-ic-exclude-1').check();
  await idle(page, 'lab');
  const report = await download(page, '#lab-save');
  const trace = await download(page, '#lab-csv');
  expect(JSON.parse(report.toString()).experiment.settings.excluded).toEqual([0]);
  for (const mode of ['mixer', 'inspect', 'live', 'fixed', 'export', 'lab']) {
    await page.locator('#mode-' + mode).click();
    if (mode === 'mixer') {
      await idle(page, mode);
      await expect(page.locator('#mx-count')).toHaveText('2');
    }
  }
  await idle(page, 'lab');
  expect((await download(page, '#lab-save')).equals(report)).toBeTruthy();
  expect((await download(page, '#lab-csv')).equals(trace)).toBeTruthy();
  await page.locator('#mode-mixer').click();
  await page.locator('#mx-dial-hz').fill('11.5');
  await expect(page.locator('#studio-status')).toContainText('exclusions cleared');
  await page.locator('#mx-process').click();
  await idle(page, 'lab');
  await expect(page.locator('#lab-ic-exclude-1')).not.toBeChecked();
  await expect(page.locator('#lab-notch')).toHaveValue('60');
  await page.locator('#studio-undo').click();
  await idle(page, 'lab');
  expect((await download(page, '#lab-save')).equals(report)).toBeTruthy();
});

test('edit and restore two branches with timeline settings and distinct pipelines', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#advanced-models')).not.toHaveAttribute('open');
  await page.locator('#studio-gallery').click();
  await page.locator('#example-score').click();
  await idle(page, 'mixer');
  await expect(page.locator('#tl-seconds')).toHaveValue('60');
  await page.locator('#studio-fork').click();
  await page.locator('#studio-name').fill('Variant');
  await page.locator('#studio-name').press('Enter');
  await page.locator('#mx-bypass').click();
  await expect(page.locator('#mx-bypass')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#studio-undo').click();
  await expect(page.locator('#mx-bypass')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('#mx-bypass')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#mode-lab').click();
  await idle(page, 'lab');
  await page.locator('#lab-highpass').selectOption('1');
  await page.locator('#mode-compare').click();
  await idle(page, 'compare');
  await page.locator('#cmp-b-notch').selectOption('50');
  await idle(page, 'compare');
  const saved = await download(page, '#studio-save');
  const project = JSON.parse(saved.toString());
  expect(project.branches).toHaveLength(2);
  expect(project.branches[0].experiment.recipe.bypass).toBe(false);
  expect(project.branches[1].experiment.recipe.bypass).toBe(true);
  expect(project.branches[1].experiment.settings.filters.highpass).toBe(1);
  expect(project.branches[1].b.filters.notch).toBe(50);
  await page.reload();
  await page.locator('#studio-file').setInputFiles({ name: 'project.json', mimeType: 'application/json', buffer: saved });
  await idle(page, 'mixer');
  await expect(page.locator('#studio-name')).toHaveValue('Variant');
  await expect(page.locator('#mx-bypass')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#studio-branch').selectOption('0');
  await idle(page, 'mixer');
  await expect(page.locator('#mx-bypass')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#tl-seconds')).toHaveValue('60');
  await page.locator('#studio-file').setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(page.locator('#studio-status')).toHaveAttribute('data-error', 'true');
  expect(JSON.parse((await download(page, '#studio-save')).toString()).branches).toEqual(project.branches);
});

test('explicit preview handoff and navigation shortcuts leave the active recording intact', async ({ page }) => {
  await page.goto('/');
  await page.locator('#state').selectOption('n2');
  await page.locator('#studio-use-live').click();
  await idle(page, 'mixer');
  await expect(page.locator('#mx-state')).toHaveValue('n2');
  await page.locator('#mode-live').click();
  await page.locator('#state').selectOption('wake_eo');
  await page.locator('#mode-mixer').click();
  await expect(page.locator('#mx-state')).toHaveValue('n2');
  await page.keyboard.press('Alt+7');
  await expect(page.locator('#out-record')).toContainText('N2');
  await page.locator('#studio-help').click();
  await expect(page.locator('#studio-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#studio-dialog')).toBeHidden();
});
