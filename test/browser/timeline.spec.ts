import { expect, test, type Locator, type Page } from '@playwright/test';
import { buffer } from 'node:stream/consumers';

async function settled(page: Page) {
  await expect(page.locator('#mx-csv')).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator('#mixer-mode')).toHaveAttribute('aria-busy', 'false');
}

async function download(page: Page, id: string) {
  await settled(page);
  const pending = page.waitForEvent('download');
  await page.locator(id).click();
  return buffer(await (await pending).createReadStream());
}

async function drag(page: Page, target: Locator, dx: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/#mixer');
  await settled(page);
  if (!await page.locator('#mx-editor').isVisible()) await page.locator('#mx-arrange > summary').click();
});

test('a 60 s score keeps precise ramps, a single blink and a marker through preset replay', async ({ page }) => {
  const el = (id: string) => page.locator('#tl-' + id);
  await el('seconds').selectOption('60');
  await el('track').selectOption('alpha');
  await el('add').click();
  await el('duration').fill('20');
  await el('fade').fill('0.125');
  await el('from').fill('1.5');
  await el('to').fill('0.2');
  await el('retune').check();
  await el('hz-from').fill('9');
  await el('hz-to').fill('12');
  await el('apply').click();

  await el('track').selectOption('blink');
  await el('time').fill('32.5');
  await el('time').press('Tab');
  await el('add').click();
  await el('units').selectOption('samples');
  await expect(el('start')).toHaveValue('8320');
  await el('duration').fill('80');
  await el('apply').click();
  await el('marker').click();
  await expect(el('shape')).toBeHidden();
  await el('label').fill('Eyes open, trial 2');
  await el('apply').click();
  await el('seconds').selectOption('30');
  await expect(el('seconds')).toHaveValue('60');
  await expect(el('status')).toContainText('before shortening');

  const saved = await download(page, '#mx-save');
  const recipe = JSON.parse(saved.toString());
  expect(recipe.timeline).toEqual({
    seconds: 60,
    clips: [
      { track: 'alpha', start: 0, end: 5120, fade: 32, from: 1.5, to: 0.2, hzFrom: 9, hzTo: 12 },
      { track: 'blink', start: 8320, end: 8400, fade: 0, from: 1, to: 1 },
    ],
    markers: [{ sample: 8320, label: 'Eyes open, trial 2' }],
  });
  expect(recipe.strips.blink.mute).toBe(false);
  const events = (await download(page, '#mx-events-csv')).toString();
  expect(events).toContain('8320,8400,32.5');
  expect(events).toContain('"Eyes open, trial 2"');
  const mix = await download(page, '#mx-csv');
  expect(mix.toString().trimEnd().split('\n')).toHaveLength(15361);
  await page.locator('#mx-reset').click();
  await expect(el('clips-0')).toHaveCount(0);
  await page.locator('#mx-file').setInputFiles({ name: 'timeline.json', mimeType: 'application/json', buffer: saved });
  await expect(el('markers-0')).toHaveText('Eyes open, trial 2');
  expect((await download(page, '#mx-csv')).equals(mix)).toBeTruthy();
});

test('drag, trim and keyboard edits stay sample-aligned and block overlapping clips', async ({ page }) => {
  const el = (id: string) => page.locator('#tl-' + id);
  await el('track').selectOption('alpha');
  await el('add').click();
  await el('units').selectOption('samples');
  const first = el('clips-0');
  await drag(page, first, 89);
  const start = Number(await el('start').inputValue());
  expect(start).toBeGreaterThan(0);
  await expect(el('duration')).toHaveValue('1280');
  await drag(page, first.locator('[data-edge=end]'), 57);
  const length = Number(await el('duration').inputValue());
  expect(length).toBeGreaterThan(1280);
  await first.press('ArrowRight');
  await expect(el('start')).toHaveValue(String(start + 1));
  await first.press('Shift+ArrowRight');
  await expect(el('start')).toHaveValue(String(start + 257));
  await el('add').click();
  await expect(el('start')).toHaveValue(String(start + 257 + length));
  await el('start').fill(String(start + 260));
  await el('apply').click();
  await expect(el('status')).toContainText('cannot overlap');
  const timeline = JSON.parse((await download(page, '#mx-save')).toString()).timeline;
  expect(timeline.clips[1].start).toBe(start + 257 + length);
  await el('remove').click();
  await expect(el('clips-1')).toHaveCount(0);
});

test('zoom and marker controls stay usable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 850 });
  const el = (id: string) => page.locator('#tl-' + id);
  await el('zoom').selectOption('8');
  await el('time').fill('24');
  await el('time').press('Tab');
  await el('marker').click();
  await el('label').fill('<b>Annotation</b>');
  await el('apply').click();
  await expect(el('markers-0')).toHaveText('<b>Annotation</b>');
  await expect(el('markers-0').locator('b')).toHaveCount(0);
  await el('markers-0').press('Shift+ArrowLeft');
  await expect(el('start')).toHaveValue('23');
  await el('track').selectOption('emg');
  await el('add').click();
  await expect(page.locator('#mx-mute-emg')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await el('remove').click();
  await expect(page.locator('#mx-mute-emg')).toHaveAttribute('aria-pressed', 'true');
});
