import { expect, test, type Page } from '@playwright/test';

const previewReady = async (page: Page) => {
  await expect(page.locator('#trace')).toHaveAttribute('data-busy', 'false', { timeout: 20_000 });
  await expect(page.locator('#trace')).toBeVisible();
  await expect(page.locator('#preview-message')).toBeHidden();
  await expect(page.locator('#version')).toContainText('physiology-v1');
};

const errors = new WeakMap<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', error => messages.push(error.message));
});
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

async function paused(page: Page) {
  await page.goto('/');
  await previewReady(page);
  await page.locator('#play').click();
  await expect(page.locator('#play')).toHaveText('play');
}

test('canceling a preview restores its original labels and rejects late frames', async ({ page }) => {
  await paused(page);
  const before = await page.locator('#filter-status').innerText();
  const restored = await page.evaluate(() => {
    const state = document.querySelector<HTMLSelectElement>('#state')!;
    const trace = document.querySelector<HTMLCanvasElement>('#trace')!;
    const image = document.querySelector<HTMLCanvasElement>('#spectrum')!.toDataURL();
    state.value = 'n3';
    state.dispatchEvent(new Event('change'));
    const pending = trace.dataset.busy === 'true' && getComputedStyle(trace).visibility === 'hidden';
    state.value = 'wake_ec';
    state.dispatchEvent(new Event('change'));
    return { pending, ready: trace.dataset.busy === 'false',
      same: image === document.querySelector<HTMLCanvasElement>('#spectrum')!.toDataURL() };
  });
  expect(restored).toEqual({ pending: true, ready: true, same: true });
  await expect(page.locator('#filter-status')).toHaveText(before);
  await expect(page.locator('#model-status')).not.toContainText('Preparing');
  await page.evaluate(() => {
    for (const [id, value] of [['state', 'n2'], ['spectral-model', 'adaptive-v7'],
      ['spectral-model', 'individual-v8'], ['seed', '83'], ['seed', '84']] as const) {
      const control = document.getElementById(id) as HTMLSelectElement;
      control.value = value;
      control.dispatchEvent(new Event('change'));
    }
  });
  await previewReady(page);
  const trace = page.locator('#trace');
  await expect(trace).toHaveAttribute('aria-label', /Individual v8.*seed 84/);
  const count = await trace.getAttribute('data-generations');
  await page.locator('#advanced-models summary').click();
  await page.locator('#spectral-model').selectOption('hmc-v3');
  await previewReady(page);
  await expect(trace).toHaveAttribute('aria-label', /HMC v3.*seed 84/);
  await expect(trace).toHaveAttribute('data-generations', count!);
  await page.locator('#hp-on').uncheck();
  await previewReady(page);
  await expect(trace).toHaveAttribute('data-generations', count!);
});

test('paused trace repaints for edits and remains idle between them', async ({ page }) => {
  await paused(page);
  const counts = await page.evaluate(async () => {
    const ctx = document.querySelector<HTMLCanvasElement>('#trace')!.getContext('2d')!;
    const original = ctx.setTransform;
    let draws = 0;
    ctx.setTransform = function (...args: unknown[]) {
      draws++;
      Reflect.apply(original, ctx, args);
    };
    const frames = async () => {
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      return draws;
    };
    const initial = await frames();
    for (const id of ['showraw', 'showaux', 'showref']) document.getElementById(id)!.click();
    const after = draws;
    const final = await frames();
    ctx.setTransform = original;
    return { initial, after, final };
  });
  expect(counts).toEqual({ initial: 0, after: 3, final: 3 });
});

test('continuous synthesis follows the latest controls and releases canceled jobs', async ({ page }) => {
  await paused(page);
  const panel = page.locator('#fullband');
  const status = page.locator('#fullband-status');
  const toggle = panel.locator('summary');
  await toggle.click();
  await expect(panel).toHaveAttribute('data-busy', 'true');
  await toggle.click();
  await expect(panel).toHaveAttribute('data-busy', 'false');
  await expect(panel).toHaveAttribute('data-synthesis-count', '0');
  await toggle.click();
  await expect(panel).toHaveAttribute('data-busy', 'true');
  await page.evaluate(() => {
    for (const [id, value] of [['seed', '333'], ['reference', 'average'], ['reference', 'laplacian']] as const) {
      const control = document.getElementById(id) as HTMLInputElement;
      control.value = value;
      control.dispatchEvent(new Event('change'));
    }
  });
  await expect(page.locator('#fullband-trace')).toBeHidden();
  await previewReady(page);
  await expect(panel).toHaveAttribute('data-busy', 'false', { timeout: 20_000 });
  await expect(status).toContainText(/seed 333.*laplacian/);
  await expect(panel).toHaveAttribute('data-synthesis-count', '1');
  await expect(page.locator('#fullband-trace')).toBeVisible();
  await page.locator('#reference').selectOption('average');
  await expect(status).toContainText(/seed 333.*average/);
  await toggle.click();
  await expect(panel).toHaveAttribute('data-busy', 'false');
  await toggle.click();
  await expect(status).toContainText(/seed 333.*average/);
  await expect(panel).toHaveAttribute('data-synthesis-count', '1');
});

test('a failed worker leaves no visible stale EEG and reset starts a fresh worker', async ({ page }) => {
  await page.addInitScript(() => {
    const WorkerImpl = window.Worker;
    let fail = true;
    window.Worker = class extends WorkerImpl {
      constructor(url: URL | string, options?: WorkerOptions) {
        if (fail) {
          fail = false;
          throw new Error('Simulated worker startup failure');
        }
        super(url, options);
      }
    };
  });
  await page.goto('/');
  await expect(page.locator('#preview-message')).toContainText('Press reset');
  await expect(page.locator('#trace-status')).toContainText('Simulated worker startup failure');
  await expect(page.locator('#trace')).toBeHidden();
  await expect(page.locator('#spectrum')).toBeHidden();
  await page.locator('#reset').click();
  await previewReady(page);
});

test('an automatic roll keeps the last complete frame visible until the next arrives', async ({ page }) => {
  await paused(page);
  await page.evaluate(() => {
    const scrub = document.querySelector<HTMLInputElement>('#scrub')!;
    scrub.value = String(Number(scrub.max) - 0.15);
    scrub.dispatchEvent(new Event('input'));
    const trace = document.querySelector<HTMLCanvasElement>('#trace')!;
    const flags: boolean[] = [];
    const observer = new MutationObserver(() => {
      if (trace.dataset.busy === 'true') {
        flags.push(getComputedStyle(trace).visibility === 'visible' &&
          document.getElementById('preview-message')!.hidden);
      } else if (flags.length) {
        observer.disconnect();
        document.getElementById('play')!.click();
        trace.dataset.roll = JSON.stringify(flags);
      }
    });
    observer.observe(trace, { attributes: true, attributeFilter: ['data-busy'] });
    document.getElementById('play')!.click();
  });
  await expect(page.locator('#trace')).toHaveAttribute('data-roll', '[true]', { timeout: 15_000 });
  await previewReady(page);
  const info = await page.evaluate(() => {
    const sim = (globalThis as unknown as { __eegsim: {
      window(): { leadingBlank: number; blankAfterSignal: number };
      elapsed(): number;
    } }).__eegsim;
    return { elapsed: sim.elapsed(), ...sim.window() };
  });
  expect(info.elapsed).toBeGreaterThanOrEqual(90);
  expect(info.leadingBlank).toBe(0);
  expect(info.blankAfterSignal).toBe(0);
});
