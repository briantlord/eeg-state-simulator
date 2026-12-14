import { test, expect, type Page } from '@playwright/test';

// The worker publishes a frame only after its trace and spectrum agree. Pixel
// assertions must never accept a cleared canvas during the transition.
const previewReady = (page: Page) =>
  expect(page.locator('#trace')).toHaveAttribute('data-busy', 'false', { timeout: 15_000 });

async function fullBandReady(page: Page, label: string) {
  await previewReady(page);
  await expect(page.locator('#fullband-status')).toContainText(label, { timeout: 15_000 });
  await expect(page.locator('#fullband')).toHaveAttribute('data-busy', 'false', { timeout: 15_000 });
}

const spectrum = (page: Page) => page.locator('#spectrum').evaluate((c) => (c as HTMLCanvasElement).toDataURL());
const browserErrors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await previewReady(page);
  await expect(page.locator('#version')).toContainText('physiology-v1');
  await expect.poll(() => page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { elapsed(): number } }).__eegsim.elapsed())).toBeGreaterThan(0);
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveText('play');
});

test.afterEach(async ({ page }) => { expect(browserErrors.get(page)).toEqual([]); });

test('late filter edits preserve Pz samples across models and trailing scope stops at the playhead', async ({ page }) => {
  await page.locator('#state').selectOption('n2');
  await page.locator('#advanced-models summary').click();
  const model = page.getByLabel('Sleep spectrum');
  await model.selectOption('adaptive-v7');
  await page.locator('#ftype button[data-v="causal"]').click();
  await previewReady(page);
  await page.evaluate(async () => {
    // Make this a *late* edit, with the worker already at the requested segment.
    await (globalThis as unknown as { __eegsim: { step(dt: number): Promise<void> } }).__eegsim.step(285);
    const slider = document.querySelector<HTMLInputElement>('#hp-slider')!;
    slider.value = '140';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await previewReady(page);
  const plot = page.locator('#spectrum');
  const status = page.locator('#filter-status');
  const range = () => plot.evaluate(c => ({ ...(c as HTMLCanvasElement).dataset }));
  const expected = await range();
  expect(expected.filterStart).toBe(String(180 * 256));
  expect(Number(expected.startSample)).toBeGreaterThan(285 * 256);
  expect(expected.endSample).toBe(String(360 * 256));
  await expect(status).toContainText('ahead of the playhead');
  const view = await spectrum(page);
  for (const choice of ['individual-v8', 'adaptive-v7']) {
    await model.selectOption(choice);
    await previewReady(page);
    expect(await range()).toEqual(expected);
    expect(await spectrum(page)).toBe(view);
  }
  await page.locator('#spectrum-scope').selectOption('trailing');
  await expect(status).toContainText('270.0-285.0 s');
  await expect(status).toContainText('preview');
  await expect(plot).toHaveAttribute('data-end-sample', String(285 * 256));
  await page.locator('#scrub').press('Home');
  await expect(status).toContainText('Waiting for one second');
  expect(await plot.getAttribute('data-end-sample')).toBeNull();
  await page.locator('#scrub').press('End');
  await page.locator('#ftype button[data-v="zeroPhase"]').click();
  await previewReady(page);
  await expect(status).toContainText('uses future samples');
  await expect(plot).toHaveAttribute('data-end-sample', String(360 * 256 - 1));
  await page.setViewportSize({ width: 899, height: 950 });
  await expect.poll(() => plot.evaluate(c =>
    (c as HTMLCanvasElement).width === Math.floor(c.clientWidth * devicePixelRatio))).toBe(true);
});

test('Pz power axis retains a hundredfold power change between recordings', async ({ page }) => {
  const { peak, louder, height } = await page.evaluate(async () => {
    const rendererUrl = '/src/render/spectrum.ts';
    const { drawSpectrum, spectrumLayout } = await import(rendererUrl);
    const canvas = document.createElement('canvas');
    canvas.style.width = '400px';
    canvas.style.height = '220px';
    document.body.append(canvas);
    const ctx = canvas.getContext('2d')!;
    // The last stroked path with both filters off is the raw PSD.
    const peakY = (amplitude: number) => {
      let yMin = Infinity;
      ctx.beginPath = () => { yMin = Infinity; };
      ctx.moveTo = ctx.lineTo = (_x, y) => { yMin = Math.min(yMin, y); };
      const raw = Float64Array.from({ length: 1024 },
        (_, i) => amplitude * Math.sin(2 * Math.PI * 10 * i / 256));
      drawSpectrum(canvas, {
        raw, filtered: raw, fs: 256, fMin: 0.005, fMax: 35, showFiltered: false,
        spec: { highpassHz: null, lowpassHz: null, type: 'causal', order: 2 },
      });
      return yMin;
    };
    const { top, bottom } = spectrumLayout(canvas);
    const result = { peak: peakY(1), louder: peakY(10), height: bottom - top };
    canvas.remove();
    return result;
  });
  // Two decades on a fixed nine-decade axis, independent of panel size.
  expect((peak - louder) / height).toBeCloseTo(2 / 9, 6);
});

test('visible spectrum follows state, seed, reference, filter and segment changes with archived panels absent', async ({ page }) => {
  await expect(page.locator('#c-chi')).toHaveCount(0);
  await expect(page.locator('#ref-note')).not.toBeEmpty();
  let before = await spectrum(page);
  await page.locator('#state').selectOption('n3');
  await previewReady(page);
  await expect.poll(() => spectrum(page)).not.toBe(before);
  before = await spectrum(page);
  await page.locator('#seed').fill('20260904');
  await page.locator('#seed').blur();
  await previewReady(page);
  await expect.poll(() => spectrum(page)).not.toBe(before);
  before = await spectrum(page);
  await page.locator('#reference').selectOption('average');
  await previewReady(page);
  await expect.poll(() => spectrum(page)).not.toBe(before);
  before = await spectrum(page);
  await page.locator('#forder').selectOption('2');
  await previewReady(page);
  await expect.poll(() => spectrum(page)).not.toBe(before);
  before = await spectrum(page);
  await page.locator('#ftype button[data-v="causal"]').click();
  await previewReady(page);
  await expect.poll(() => spectrum(page)).not.toBe(before);
  before = await spectrum(page);
  await page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { step(dt: number): Promise<void> } }).__eegsim.step(95));
  await previewReady(page);
  await expect.poll(() => spectrum(page)).not.toBe(before);
  await page.screenshot({ path: 'prep/out/browser-stabilized.png', fullPage: true });
});

test('continuous overview exposes duration and mechanism controls and fails closed in causal mode', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#fullband summary').click();
  await fullBandReady(page, '120 s continuous record');
  await expect(page.locator('#fullband-status')).toContainText('excluding shaded edges');
  await expect(page.locator('#fullband-trace')).toBeVisible();
  await page.locator('#fullband-duration').selectOption('300');
  await fullBandReady(page, '300 s continuous record');
  await page.locator('#isf-cortical').uncheck();
  await fullBandReady(page, '300 s continuous record');
  await expect(page.locator('#fullband')).toHaveAttribute('data-record-key', /"infraSlowCortical":false/);
  await page.locator('#state').selectOption('n2');
  await fullBandReady(page, 'n2 ·');
  await page.locator('#ftype button[data-v="causal"]').click();
  await previewReady(page);
  await expect(page.locator('#fullband-status')).toContainText('unavailable in causal mode');
  await expect(page.locator('#fullband-trace')).toBeHidden();
  await expect(page.locator('#fullband-spectrum')).toBeHidden();
  await page.locator('#ftype button[data-v="zeroPhase"]').click();
  await fullBandReady(page, '300 s continuous record');
  await expect(page.locator('#fullband-trace')).toBeVisible();
  expect(errors).toEqual([]);
  await page.screenshot({ path: 'prep/out/browser-fullband.png', fullPage: true });
});

test('clinical preview explains missing context and invalid seeds leave the signal intact', async ({ page }) => {
  await expect(page.locator('#trace-status')).toContainText('Filter preview only');
  await expect(page.locator('#filter-status')).toContainText('Filtered power below');
  const seed = page.locator('#seed');
  const initial = await seed.inputValue();
  const before = await spectrum(page);
  for (const bad of ['4294967296', '-1', '3.25', '']) {
    await seed.fill(bad);
    await seed.blur();
    await expect(seed).toHaveValue(initial);
    await expect(page.locator('#seed-status')).toContainText('seed is unchanged');
  }
  expect(await spectrum(page)).toEqual(before);
  await page.locator('#hp-on').uncheck();
  await previewReady(page);
  await expect(page.locator('#filter-status')).toContainText('Both curves use the same interval');
});

test('EEG and raw overlay draw negative voltage up while auxiliary positive voltage draws up', async ({ page }) => {
  const paths = await page.evaluate(async () => {
    // Exercise the actual renderer; capture its canvas paths rather than testing a duplicate sign formula.
    const rendererUrl = '/src/render/trace.ts';
    const { drawTrace } = await import(rendererUrl);
    const paths: number[][][] = [];
    let path: number[][] = [];
    const noop = () => {};
    const ctx = new Proxy({
      beginPath: () => { path = []; },
      moveTo: (x: number, y: number) => path.push([x, y]),
      lineTo: (x: number, y: number) => path.push([x, y]),
      stroke: () => paths.push(path),
      measureText: () => ({ width: 0 }),
    }, { get: (target, prop) => Reflect.get(target, prop) ?? noop });
    const canvas = { clientWidth: 800, clientHeight: 400, width: 800, height: 400,
      getContext: () => ctx } as unknown as HTMLCanvasElement;
    const pulse = new Float64Array([0, -10, 0, 10, 0]);
    drawTrace(canvas, { channels: [pulse], raw: [pulse], labels: ['test'], fs: 5,
      windowS: 1, tOffsetS: 0, sensitivityUvPerMm: 1, pxPerMm: 1,
      aux: [{ label: 'ECG', data: pulse, unit: 'uV' }] });
    return paths.filter((path) => path.length === 5);
  });
  expect(paths).toHaveLength(3);
  for (const path of paths.slice(0, 2)) {
    expect(path[1]![1]!).toBeLessThan(path[0]![1]!);
    expect(path[3]![1]!).toBeGreaterThan(path[0]![1]!);
  }
  expect(paths[2]![1]![1]!).toBeGreaterThan(paths[2]![0]![1]!);
  expect(paths[2]![3]![1]!).toBeLessThan(paths[2]![0]![1]!);
});
