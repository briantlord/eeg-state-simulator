import { buffer } from 'node:stream/consumers';
import { expect, test, type Page } from '@playwright/test';

async function settled(page: Page) {
  await expect(page.locator('#lab-mode')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await expect(page.locator('#lab-save')).toBeEnabled();
  await expect(page.locator('#lab-status')).not.toHaveClass(/pl-danger/);
}

async function download(page: Page, selector: string) {
  const pending = page.waitForEvent('download');
  await page.locator(selector).click();
  return buffer(await (await pending).createReadStream());
}

test('default notch reduces error and reset restores the unprocessed signal', async ({ page }) => {
  await page.goto('/');
  await page.locator('#mode-lab').click();
  await settled(page);
  await expect(page.locator('#lab-input')).toHaveValue('blink');
  await expect(page.locator('#lab-notch')).toHaveValue('60');
  const before = await page.locator('#lab-before').innerText();
  expect(parseFloat(await page.locator('#lab-after').innerText())).toBeLessThan(parseFloat(before));
  await expect(page.locator('#lab-rows tr')).toHaveCount(19);
  await page.locator('#lab-reset').click();
  await settled(page);
  await expect(page.locator('#lab-notch')).toHaveValue('0');
  await expect(page.locator('#lab-before')).toHaveText(before);
  await expect(page.locator('#lab-after')).toHaveText(before);
  await expect(page.locator('#lab-change')).toHaveText(/^0\.00 /);
  await expect(page.locator('#lab-retained')).toHaveText('100.0%');
});

test('Process mix hands off the edited source recipe and respects a later bypass', async ({ page }) => {
  await page.goto('/#mixer');
  await expect(page.locator('#mx-csv')).toBeEnabled({ timeout: 20_000 });
  await page.locator('#mx-seed').fill('394');
  await page.locator('#mx-seed').press('Enter');
  await page.locator('#mx-reference').selectOption('average');
  await page.locator('#mx-dial-hz').fill('11.5');
  await page.locator('#mx-artifacts').click();
  await page.locator('#mx-enable').click();
  await page.locator('#mx-dial-rate').fill('16');
  await expect(page.locator('#mx-csv')).toBeEnabled();
  const preset = JSON.parse((await download(page, '#mx-save')).toString());
  await page.locator('#mx-process').click();
  await settled(page);
  await expect(page.locator('#mode-lab')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#lab-input')).toHaveValue('mixer');
  await expect(page.locator('#lab-record')).toContainText('Seed 394');
  const report = JSON.parse((await download(page, '#lab-save')).toString());
  expect(report.experiment.recipe).toEqual(preset);
  expect(report.overall.before).toBeGreaterThan(0);
  expect(report.overall.after).toBe(report.overall.before);
  await page.locator('#mode-mixer').click();
  await page.locator('#mx-bypass').click();
  await page.locator('#mx-process').click();
  await settled(page);
  await expect(page.locator('#lab-before')).toHaveText(/^0\.00 /);
});

test('motion rejection keeps timestamps and blanks rejected output on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/#lab');
  await settled(page);
  await page.locator('#lab-input').selectOption('motion');
  await settled(page);
  const retained = parseFloat(await page.locator('#lab-retained').innerText());
  expect(retained).toBeGreaterThan(0);
  expect(retained).toBeLessThan(100);
  const rows = (await download(page, '#lab-csv')).toString().trimEnd().split('\n').slice(1);
  expect(rows).toHaveLength(30 * 256);
  const index = rows.findIndex(row => row.split(',')[3] === '1');
  expect(index).toBeGreaterThanOrEqual(0);
  const fields = rows[index]!.split(',');
  expect(fields.slice(0, 4)).toEqual([String(index), String(index / 256), 'T3', '1']);
  expect(fields.slice(6)).toEqual(['', '', '', '', '']);
  await page.locator('#lab-threshold').fill('1');
  await settled(page);
  await expect(page.locator('#lab-retained')).toHaveText('0.0%');
  await expect(page.locator('#lab-read-time')).toContainText('Rejected');
  await expect(page.locator('#lab-read-processed')).toHaveText('—');
  await expect(page.locator('#lab-read-error')).toHaveText('—');
  await page.locator('#lab-threshold').fill('0');
  await settled(page);
  await expect(page.locator('#lab-retained')).toHaveText('100.0%');
  await expect(page.locator('#lab-read-processed')).toContainText('µV');
  await page.locator('#lab-scores summary').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('ICA exclusions are manual, cleared by refitting and restored by a matching report', async ({ page }) => {
  await page.goto('/#lab');
  await settled(page);
  const initial = await page.locator('#lab-after').innerText();
  await page.locator('#lab-ica').click();
  await settled(page);
  await expect(page.locator('#lab-after')).toHaveText(initial);
  await page.locator('#lab-inspect').click();
  await expect(page.locator('#lab-ic-title')).toBeFocused();
  await page.locator('#lab-ic-inspect-2').click();
  await expect(page.locator('#lab-ic-label')).toContainText('IC 2');
  await expect(page.locator('#lab-ic-explanation')).toBeHidden();
  await page.locator('#lab-ic-truth').check();
  await expect(page.locator('#lab-ic-explanation')).toBeVisible();
  const exclude = page.locator('#lab-ic-exclude-2');
  await exclude.check();
  await settled(page);
  await expect(page.locator('#lab-fit')).toContainText('1 excluded');
  const report = await download(page, '#lab-save');
  expect(JSON.parse(report.toString()).experiment.settings.excluded).toEqual([1]);
  await page.locator('#lab-highpass').selectOption('1');
  await settled(page);
  await expect(exclude).not.toBeChecked();
  await expect(page.locator('#lab-ic-clear')).toBeDisabled();
  await page.locator('#lab-file').setInputFiles({ name: 'report.json', mimeType: 'application/json', buffer: report });
  await expect(page.locator('#lab-input')).toHaveValue('file');
  await settled(page);
  await expect(page.locator('#lab-highpass')).toHaveValue('0');
  await expect(exclude).toBeChecked();
  expect(JSON.parse((await download(page, '#lab-save')).toString())).toEqual(JSON.parse(report.toString()));

  const modified = JSON.parse(report.toString());
  modified.excludedMaps[0][0] += 1;
  await page.locator('#lab-file').setInputFiles({
    name: 'wrong-map.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(modified)),
  });
  await expect(page.locator('#lab-status')).toContainText('maps differ');
  expect(await download(page, '#lab-save')).toEqual(report);
});

test('cancel keeps the last verified lead and rapid edits only publish the latest result', async ({ page }) => {
  await page.goto('/#lab');
  await settled(page);
  await page.locator('#lab-lead').selectOption('7');
  const before = await download(page, '#lab-save');
  await page.evaluate(() => {
    document.getElementById('lab-ica')!.click();
    document.getElementById('lab-cancel')!.click();
  });
  await expect(page.locator('#lab-status')).toContainText('canceled');
  expect(await download(page, '#lab-save')).toEqual(before);
  await page.evaluate(() => {
    const slider = document.querySelector<HTMLInputElement>('#lab-threshold')!;
    for (const value of ['1', '30', '120', '0']) {
      slider.value = value;
      slider.dispatchEvent(new Event('input'));
    }
  });
  await settled(page);
  expect(await download(page, '#lab-save')).toEqual(before);
});

test('canceling ICA during a queued branch switch preserves both saved pipelines', async ({ page }) => {
  await page.goto('/#lab');
  await settled(page);
  await page.locator('#lab-ica').click();
  await settled(page);
  await page.locator('#lab-ic-exclude-1').check();
  await settled(page);
  await page.locator('#studio-fork').click();
  await page.locator('#lab-reset').click();
  await settled(page);
  const before = JSON.parse((await download(page, '#studio-save')).toString());
  expect(before.branches[0].experiment.settings.excluded).toEqual([0]);
  expect(before.branches[1].experiment.settings.excluded).toEqual([]);

  // One turn guarantees the fit is still pending when the switch and cancel arrive.
  await page.evaluate(() => {
    document.getElementById('lab-ica')!.click();
    const branch = document.querySelector<HTMLSelectElement>('#studio-branch')!;
    branch.value = '0';
    branch.dispatchEvent(new Event('change'));
    document.getElementById('lab-cancel')!.click();
  });
  await settled(page);
  await expect(page.locator('#studio-branch')).toHaveValue('0');
  await expect(page.locator('#lab-ic-exclude-1')).toBeChecked();
  const after = JSON.parse((await download(page, '#studio-save')).toString());
  expect(after.branches).toEqual(before.branches);

  // Cancel the destination's own initial fit too. A later threshold edit must
  // preserve the settings committed before there was a result for this view.
  await page.locator('#studio-branch').selectOption('1');
  await settled(page);
  await page.evaluate(() => {
    const branch = document.querySelector<HTMLSelectElement>('#studio-branch')!;
    branch.value = '0';
    branch.dispatchEvent(new Event('change'));
    document.getElementById('lab-cancel')!.click();
  });
  await expect(page.locator('#lab-save')).toBeDisabled();
  await page.locator('#lab-threshold').fill('110');
  await settled(page);
  await expect(page.locator('#lab-ic-exclude-1')).toBeChecked();
});

test('Reset interrupts a pending ICA fit and publishes the unprocessed result', async ({ page }) => {
  await page.goto('/#lab');
  await settled(page);
  const workers = await Promise.all(page.workers().map(async worker => ({
    worker, name: await worker.evaluate(() => self.name),
  })));
  const studio = workers.find(entry => entry.name === 'studio')!.worker;
  // Verify interruption directly, independent of how fast ICA runs on this machine.
  const stopped = studio.waitForEvent('close', { timeout: 5_000 });
  await page.evaluate(() => {
    document.getElementById('lab-ica')!.click();
    document.getElementById('lab-reset')!.click();
  });
  await stopped;
  await settled(page);
  await expect(page.locator('#lab-ica')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#lab-notch')).toHaveValue('0');
  await expect(page.locator('#lab-after')).toHaveText(await page.locator('#lab-before').innerText());
});
