import { expect, test } from '@playwright/test';
import { INDIVIDUAL_MODEL, individualTruth } from '../../src/core/generators/individualModel.ts';

test('sleep comparison matches seed and playhead, restores the trace and refreshes both views', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#version')).toContainText('physiology-v1');
  await page.locator('#play').click();
  const model = page.getByLabel('Sleep spectrum');
  const state = page.locator('#state');
  const seed = await page.locator('#seed').inputValue();
  const canvas = (selector: string) => page.locator(selector).evaluate(c => (c as HTMLCanvasElement).toDataURL());
  const elapsed = () => page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { elapsed(): number } }).__eegsim.elapsed());
  await expect(model).toHaveValue('reference');
  const wake = await canvas('#spectrum');
  for (const value of ['individual-v8', 'adaptive-v7', 'traveling-v6', 'regional-v5', 'hmc-v4']) {
    await model.selectOption(value);
    await expect(page.locator('#participant-seed')).toBeHidden();
    await expect(page.locator('#version')).toContainText('Reference spectrum');
    expect(await canvas('#spectrum')).toBe(wake);
  }
  await model.selectOption('hmc-v3');
  await expect(page.locator('#model-status')).toContainText('reference for wake');
  await expect(page.locator('#version')).toContainText('Reference spectrum');
  expect(await canvas('#spectrum')).toBe(wake);
  await state.selectOption('n1');
  await expect(page.locator('#model-status')).toContainText('Experimental fit');
  await expect(page.locator('#trace')).toHaveAccessibleName(/N1 EEG, HMC v3/);
  await page.locator('#scrub').press('End');
  await expect.poll(elapsed).toBeGreaterThan(0);
  const paused = await elapsed();
  const common = await canvas('#spectrum');
  for (const value of ['individual-v8', 'adaptive-v7', 'traveling-v6', 'regional-v5', 'hmc-v4']) {
    await model.selectOption(value);
    await expect(page.locator('#model-status')).toContainText('uses the HMC v3 fit');
    await expect(page.locator('#participant-seed')).toBeHidden();
    expect(await canvas('#spectrum')).toBe(common);
  }
  await model.selectOption('hmc-v3');
  await page.locator('#fullband summary').click();
  const full = page.locator('#fullband-status');
  await expect(full).toContainText('HMC v3');
  const hmcTrace = await canvas('#trace');
  const hmcSpectrum = await canvas('#spectrum');
  const hmcFull = await canvas('#fullband-spectrum');
  await model.selectOption('reference');
  await expect(page.locator('#trace')).toHaveAccessibleName(/N1 EEG, Reference/);
  await expect(full).toContainText('Reference');
  await expect.poll(() => canvas('#trace')).not.toBe(hmcTrace);
  expect(await canvas('#spectrum')).not.toBe(hmcSpectrum);
  expect(await canvas('#fullband-spectrum')).not.toBe(hmcFull);
  expect(await elapsed()).toBe(paused);
  await model.selectOption('hmc-v3');
  await expect(full).toContainText('HMC v3');
  await expect.poll(() => canvas('#trace')).toBe(hmcTrace);
  expect(await canvas('#spectrum')).toBe(hmcSpectrum);
  expect(await canvas('#fullband-spectrum')).toBe(hmcFull);
  expect(await elapsed()).toBe(paused);
  await expect(page.locator('#seed')).toHaveValue(seed);
  await expect(page.locator('#play')).toHaveText('play');

  await page.locator('#fullband summary').click();
  // An idle comparison arm must catch up through a segment change and follow backward scrubs.
  await page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { step(dt: number): void } }).__eegsim.step(20));
  const afterJoin = await elapsed();
  const rolled = await canvas('#spectrum');
  await model.selectOption('reference');
  expect(await elapsed()).toBe(afterJoin);
  expect(await canvas('#spectrum')).not.toBe(rolled);
  await page.locator('#scrub').press('Home');
  const rewound = await elapsed();
  expect(rewound).toBeLessThan(afterJoin);
  await model.selectOption('hmc-v3');
  expect(await elapsed()).toBe(rewound);
  expect(await canvas('#spectrum')).toBe(rolled);

  // Selecting wake or a fresh seed cannot revive a stale stream.
  await state.selectOption('wake_ec');
  expect(await canvas('#spectrum')).toBe(wake);
  await state.selectOption('n1');
  await page.locator('#seed').fill('1001');
  await page.locator('#seed').blur();
  const fresh = await canvas('#spectrum');
  expect(fresh).not.toBe(hmcSpectrum);
  await model.selectOption('reference');
  expect(await canvas('#spectrum')).not.toBe(fresh);
  await model.selectOption('hmc-v3');
  expect(await canvas('#spectrum')).toBe(fresh);
  await state.selectOption('n3');
  await expect(page.locator('#model-status')).toContainText('Use Reference for slow-wave scoring');
  await model.selectOption('reference');
  await expect(page.locator('#model-status')).not.toContainText('underproduces');
  expect(errors).toEqual([]);
});

test('N3 preserves all spectral choices across time, full-band generation and scrubbing', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#version')).toContainText('physiology-v1');
  await page.locator('#play').click();
  await page.locator('#state').selectOption('n3');
  const model = page.getByLabel('Sleep spectrum');
  const seed = await page.locator('#seed').inputValue();
  const scrub = page.locator('#scrub');
  const elapsed = () => page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { elapsed(): number } }).__eegsim.elapsed());
  const spectrum = () => page.locator('#spectrum').evaluate(c => (c as HTMLCanvasElement).toDataURL());
  await scrub.press('End');
  const paused = await elapsed();
  const labels = {
    reference: 'Reference', 'hmc-v3': 'HMC v3', 'hmc-v4': 'HMC v4',
    'regional-v5': 'Regional v5', 'traveling-v6': 'Traveling v6', 'adaptive-v7': 'Adaptive v7',
    'individual-v8': 'Individual v8',
  };
  const choices = Object.keys(labels) as (keyof typeof labels)[];
  const spectra = new Map<string, string>();
  await page.locator('#fullband summary').click();
  for (const value of choices) {
    await model.selectOption(value);
    await expect(page.locator('#version')).toContainText(labels[value]);
    await expect(page.locator('#fullband-status')).toContainText(labels[value], { timeout: 15000 });
    const note = page.locator('#model-status');
    if (value === 'hmc-v3') await expect(note).toContainText('underproduces');
    if (value === 'hmc-v4') await expect(note).toContainText('Experimental N3');
    if (value === 'regional-v5') await expect(note).toContainText('varies N3 activity');
    if (value === 'traveling-v6') await expect(note).toContainText('sigma power');
    if (value === 'adaptive-v7') await expect(note).toContainText('frequency band');
    if (value === 'individual-v8') await expect(note).toContainText('frontal and posterior sigma gains');
    spectra.set(value, await spectrum());
    expect(await elapsed()).toBe(paused);
  }
  // Without either offset the v8 prototype reproduces v7, including the unscaled sigma field.
  const samePrototype = INDIVIDUAL_MODEL.frontalOffset === 0 && INDIVIDUAL_MODEL.posteriorOffset === 0;
  if (samePrototype) expect(spectra.get('individual-v8')).toBe(spectra.get('adaptive-v7'));
  expect(new Set(spectra.values()).size).toBe(choices.length - Number(samePrototype));
  await page.locator('#fullband summary').click();
  for (const value of choices) {
    await model.selectOption(value);
    expect(await spectrum()).toBe(spectra.get(value));
  }

  await page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { step(dt: number): void } }).__eegsim.step(15));
  const advanced = await elapsed();
  for (const value of choices) {
    await model.selectOption(value);
    expect(await elapsed()).toBe(advanced);
    const rolled = await spectrum();
    expect(rolled).not.toBe(spectra.get(value));
    spectra.set(value, rolled);
  }
  await scrub.press('Home');
  const rewound = await elapsed();
  expect(rewound).toBeLessThan(advanced);
  for (const value of choices) {
    await model.selectOption(value);
    expect(await elapsed()).toBe(rewound);
    expect(await spectrum()).toBe(spectra.get(value));
  }
  await expect(page.locator('#seed')).toHaveValue(seed);
  await expect(page.locator('#play')).toHaveText('play');
  expect(errors).toEqual([]);
});

test('a participant can be held fixed or changed independently of seed and time in both views', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('#version')).toContainText('physiology-v1');
  await page.locator('#play').click();
  const model = page.getByLabel('Sleep spectrum');
  const person = page.getByLabel('Participant seed');
  const gains = page.locator('#participant-gains td');
  const state = page.locator('#state');
  const seed = page.locator('#seed');
  const full = page.locator('#fullband-status');
  const status = page.locator('#participant-status');
  const canvas = (id: string) => page.locator(id).evaluate(c => (c as HTMLCanvasElement).toDataURL());
  const elapsed = () => page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { elapsed(): number } }).__eegsim.elapsed());
  const fixedSeed = await seed.inputValue();
  await state.selectOption('n3');
  await expect(person).toBeHidden();
  await model.selectOption('regional-v5');
  await expect(person).toBeVisible();
  await expect(person).toHaveValue('');
  const neutral = ['1.00×', '1.00×', '1.00×'];
  await expect(gains).toHaveText(neutral);
  await page.locator('#scrub').press('End');
  const paused = await elapsed();
  await page.locator('#fullband summary').click();
  await expect(full).toContainText('standard prototype', { timeout: 15000 });
  const prototype = await canvas('#spectrum');
  const prototypeFull = await canvas('#fullband-spectrum');
  await person.fill('0');
  await person.press('Enter');
  await expect(full).toContainText('participant 0', { timeout: 15000 });
  await expect(page.locator('#trace')).toHaveAccessibleName(/Regional v5.*participant 0/);
  expect(await gains.allTextContents()).not.toEqual(neutral);
  const specific = await canvas('#spectrum');
  const specificFull = await canvas('#fullband-spectrum');
  expect(specific).not.toBe(prototype);
  expect(specificFull).not.toBe(prototypeFull);
  for (const bad of ['-1', '3.25', '4294967296', '3e4', 'unusable']) {
    await person.fill(bad);
    await person.blur();
    await expect(person).toHaveValue('0');
    await expect(status).toContainText('participant is unchanged');
  }
  expect(await canvas('#spectrum')).toBe(specific);
  expect(await canvas('#fullband-spectrum')).toBe(specificFull);
  await person.fill('');
  await person.blur();
  await expect(full).toContainText('standard prototype', { timeout: 15000 });
  await expect(status).toHaveText('');
  await expect(gains).toHaveText(neutral);
  expect(await canvas('#spectrum')).toBe(prototype);
  expect(await canvas('#fullband-spectrum')).toBe(prototypeFull);
  expect(await elapsed()).toBe(paused);
  await page.locator('#fullband summary').click();
  await person.fill('4294967295');
  await person.blur();
  await expect(page.locator('#version')).toContainText('participant 4294967295');
  const stableGains = await gains.allTextContents();
  await model.selectOption('hmc-v4');
  await expect(person).toBeHidden();
  await model.selectOption('regional-v5');
  await expect(person).toHaveValue('4294967295');
  await page.evaluate(() =>
    (globalThis as unknown as { __eegsim: { step(dt: number): void } }).__eegsim.step(15));
  const advanced = await elapsed();
  const rolled = await canvas('#spectrum');
  await person.fill('0');
  await person.blur();
  expect(await canvas('#spectrum')).not.toBe(rolled);
  await person.fill('4294967295');
  await person.blur();
  expect(await canvas('#spectrum')).toBe(rolled);
  expect(await elapsed()).toBe(advanced);
  await expect(seed).toHaveValue(fixedSeed);
  await state.selectOption('wake_eo');
  await expect(person).toBeHidden();
  await expect(page.locator('#version')).toContainText('Reference spectrum');
  await state.selectOption('n3');
  await seed.fill('33');
  await seed.blur();
  await expect(person).toHaveValue('4294967295');
  await expect(page.locator('#trace')).toHaveAccessibleName(/participant 4294967295.*seed 33/);
  await expect(gains).toHaveText(stableGains);
  await expect(page.locator('#play')).toHaveText('play');
  expect(errors).toEqual([]);
});

test('regional comparisons share the participant and only Adaptive v7 shows a common sigma gain', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('#play').click();
  await page.locator('#state').selectOption('n3');
  await page.locator('#scrub').press('End');
  const model = page.getByLabel('Sleep spectrum');
  const person = page.getByLabel('Participant seed');
  const gains = page.locator('#participant-gains td');
  const sigma = page.getByLabel('Sigma gain vs. prototype');
  const spectrum = () => page.locator('#spectrum').evaluate(c => (c as HTMLCanvasElement).toDataURL());
  await model.selectOption('regional-v5');
  const v5Prototype = await spectrum();
  const prototypeGains = await gains.allTextContents();
  await model.selectOption('adaptive-v7');
  const v7Prototype = await spectrum();
  await expect(sigma).toBeVisible();
  await expect(sigma).toHaveText('1.00x');
  await model.selectOption('traveling-v6');
  await expect(sigma).toBeHidden();
  const v6Prototype = await spectrum();
  await expect(person).toBeVisible();
  await expect(gains).toHaveText(prototypeGains);
  await person.fill('0');
  await person.press('Enter');
  await expect(page.locator('#trace')).toHaveAccessibleName(/Traveling v6.*participant 0/);
  const participant = await gains.allTextContents();
  expect(participant).not.toEqual(prototypeGains);
  const v6Participant = await spectrum();
  expect(v6Participant).not.toBe(v6Prototype);
  await page.locator('#fullband summary').click();
  await expect(page.locator('#fullband-status')).toContainText(/Traveling v6.*participant 0/, { timeout: 15000 });
  await model.selectOption('adaptive-v7');
  await expect(page.locator('#trace')).toHaveAccessibleName(/Adaptive v7.*participant 0/);
  await expect(page.locator('#fullband-status')).toContainText(/Adaptive v7.*participant 0/, { timeout: 15000 });
  await expect(gains).toHaveText(participant);
  await expect(sigma).toBeVisible();
  await expect(sigma).toHaveText(/^\d+\.\d{2}x$/);
  await expect(sigma).not.toHaveText('1.00x');
  const sigmaGain = await sigma.innerText();
  const v7Participant = await spectrum();
  expect(v7Participant).not.toBe(v7Prototype);
  expect(v7Participant).not.toBe(v6Participant);
  await page.locator('#fullband summary').click();
  await model.selectOption('regional-v5');
  await expect(sigma).toBeHidden();
  await expect(gains).toHaveText(participant);
  await expect(person).toHaveValue('0');
  expect(await spectrum()).not.toBe(v5Prototype);
  expect(await spectrum()).not.toBe(v6Participant);
  await person.fill('');
  await person.blur();
  expect(await spectrum()).toBe(v5Prototype);
  await model.selectOption('traveling-v6');
  await expect(page.locator('#version')).toContainText('standard prototype');
  await expect(gains).toHaveText(prototypeGains);
  expect(await spectrum()).toBe(v6Prototype);
  await model.selectOption('adaptive-v7');
  await expect(sigma).toHaveText('1.00x');
  expect(await spectrum()).toBe(v7Prototype);
  await person.fill('0');
  await person.blur();
  expect(await spectrum()).toBe(v7Participant);
  await page.locator('#seed').fill('33');
  await page.locator('#seed').blur();
  await expect(sigma).toHaveText(sigmaGain);
  await expect(gains).toHaveText(participant);
  expect(await spectrum()).not.toBe(v7Participant);
  await page.locator('#state').selectOption('n2');
  await expect(sigma).toBeHidden();
  await expect(person).toBeHidden();
  await expect(page.locator('#version')).toContainText('Adaptive v7 (experimental) spectrum');
  expect(errors).toEqual([]);
});

test('Individual v8 displays two regional sigma gains and preserves them independently of recording seed', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('#play').click();
  const state = page.locator('#state');
  const model = page.getByLabel('Sleep spectrum');
  const person = page.getByLabel('Participant seed');
  const gains = page.locator('#regional-sigma output');
  const common = page.locator('#gain-sigma');
  const full = page.locator('#fullband-status');
  const canvas = (id: string) => page.locator(id).evaluate(c => (c as HTMLCanvasElement).toDataURL());
  await state.selectOption('n3');
  await model.selectOption('individual-v8');
  await page.locator('#scrub').press('End');
  const time = await page.locator('#scrub').inputValue();
  await expect(page.locator('#regional-sigma')).toBeVisible();
  await expect(common).toBeHidden();
  const expected = (participantSeed?: number) => {
    const truth = individualTruth(INDIVIDUAL_MODEL, participantSeed);
    return [truth.frontalGain, truth.posteriorGain].map(g => `${g.toFixed(2)}x`);
  };
  const prototype = expected();
  await expect(gains).toHaveText(prototype);
  await person.fill('0');
  await person.press('Enter');
  const personal = expected(0);
  await expect(gains).toHaveText(personal);
  const slow = await page.locator('#participant-gains td').allTextContents();
  const v8 = await canvas('#spectrum');
  await page.locator('#fullband summary').click();
  await expect(full).toContainText(/Individual v8.*participant 0/, { timeout: 15000 });
  await model.selectOption('adaptive-v7');
  await expect(full).toContainText(/Adaptive v7.*participant 0/, { timeout: 15000 });
  await expect(page.locator('#regional-sigma')).toBeHidden();
  await expect(common).toBeVisible();
  await expect(page.locator('#participant-gains td')).toHaveText(slow);
  expect(await canvas('#spectrum')).not.toBe(v8);
  await page.locator('#fullband summary').click();
  await model.selectOption('individual-v8');
  await expect(page.locator('#trace')).toHaveAccessibleName(/Individual v8.*participant 0/);
  await expect(page.locator('#scrub')).toHaveValue(time);
  await expect(common).toBeHidden();
  await expect(gains).toHaveText(personal);
  expect(await canvas('#spectrum')).toBe(v8);
  await page.locator('#seed').fill('33');
  await page.locator('#seed').blur();
  await expect(gains).toHaveText(personal);
  expect(await canvas('#spectrum')).not.toBe(v8);
  await state.selectOption('n2');
  await expect(page.locator('#regional-sigma')).toBeHidden();
  await expect(common).toBeHidden();
  await expect(person).toBeHidden();
  await expect(page.locator('#version')).toContainText('Individual v8 (experimental) spectrum');
  await state.selectOption('n3');
  await expect(gains).toHaveText(personal);
  await person.fill('');
  await person.blur();
  await expect(gains).toHaveText(prototype);
  expect(errors).toEqual([]);
});
