import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyReference, REFERENCE_LABEL, type ReferenceMode } from '../src/analysis/referencing.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { releasedOptions } from '../src/core/release.ts';
import { STATE_IDS } from '../src/core/types/state.ts';
import { createMixer } from '../src/mixer/engine.ts';
import { FS, IDS, LEAD, N, parseRecipe, preset, SECONDS, type Signals } from '../src/mixer/model.ts';

function equal(actual: Signals, expected: Signals): void {
  assert.equal(actual.length, CHANNELS.length);
  for (const [c, row] of actual.entries()) {
    assert.equal(row.length, N);
    assert.ok(Buffer.from(row.buffer).equals(Buffer.from(expected[c]!.buffer)),
      `Samples differ at ${CHANNELS[c]}`);
  }
}

/** Compare linear edits after rereferencing, allowing for floating-point summation order. */
function checkSum(actual: Signals, ...terms: [number, Signals][]): void {
  let error = 0;
  for (const [c, row] of actual.entries()) {
    const sum = new Float64Array(N);
    for (const [gain, signals] of terms) {
      const input = signals[c]!;
      for (let i = 0; i < N; i++) sum[i] = sum[i]! + gain * input[i]!;
    }
    for (let i = 0; i < N; i++) error = Math.max(error, Math.abs(row[i]! - sum[i]!));
  }
  assert.ok(error < 1e-9, `Maximum mix discrepancy ${error} uV`);
}

function active(signals: Signals): boolean {
  return signals.some(row => row.some(x => x !== 0));
}

test('neutral mixer matches the released epoch in every state and reference, even after transfer', () => {
  const render = createMixer();
  const seed = 42;
  for (const state of STATE_IDS) {
    const epoch = composeState(seed, state, N, FS, releasedOptions());
    for (const mode of Object.keys(REFERENCE_LABEL) as ReferenceMode[]) {
      const recipe = preset(state, seed, mode);
      const result = render(parseRecipe(JSON.parse(JSON.stringify(recipe))), LEAD[state]);
      assert.equal(result.neutral, true);
      equal(result.mix, applyReference(epoch.channels, mode).channels);
      equal(result.original, result.mix);
      const transfer = [...result.mix, ...result.original, ...result.source].map(row => row.buffer);
      structuredClone(result, { transfer });
      assert.equal(result.source[0]!.byteLength, 0);
    }
  }
});

test('gain, multiple solos, muting and adding an absent rhythm act only on their tracks', () => {
  const render = createMixer();
  const recipe = preset('wake_ec', 9, 'average');
  const { alpha, beta } = recipe.strips;
  const native = render(recipe, 'alpha');
  assert.equal(beta.mute, true);
  beta.params.hz = 24;
  const preview = render(recipe, 'beta');
  assert.ok(active(preview.source));
  equal(preview.mix, native.mix);
  beta.mute = false;
  const added = render(recipe, 'beta');
  assert.ok(active(added.source));
  checkSum(added.mix, [1, native.mix], [1, added.source]);
  alpha.gain = 1.75;
  const louder = render(recipe, 'alpha');
  assert.equal(louder.neutral, false);
  checkSum(louder.source, [1.75, native.source]);
  checkSum(louder.mix, [1, added.mix], [0.75, native.source]);
  equal(render(recipe, 'beta').source, added.source);
  beta.solo = true;
  checkSum(render(recipe, 'alpha').mix, [1, added.source]);
  alpha.solo = true;
  checkSum(render(recipe, 'beta').mix, [1, added.source], [1.75, native.source]);
  alpha.gain = 0;
  checkSum(render(recipe, 'beta').mix, [1, added.source]);
  for (const id of IDS) {
    recipe.strips[id].mute = true;
    recipe.strips[id].solo = false;
  }
  const muted = render(recipe, 'beta');
  assert.equal(active(muted.mix), false);
  equal(muted.source, added.source);
});

test('depth edits preserve the original, refresh cached carriers and replay exactly from JSON', () => {
  const render = createMixer();
  const recipe = preset('rem', 11, 'contralateral');
  const original = render(recipe, 'alpha');
  const before = render(recipe, 'infra');
  recipe.strips.infra.params.depth = 0;
  const result = render(recipe, 'alpha');
  const control = composeState(recipe.seed, recipe.state, N, FS, releasedOptions({ infraSlowModulation: false }));
  checkSum(result.mix, [1, applyReference(control.channels, recipe.reference).channels]);
  equal(result.original, original.mix);
  equal(render(recipe, 'infra').source, before.source);
  assert.notDeepEqual(result.source[0], original.source[0]);
  recipe.strips.alpha.params.hz = 11.5;
  recipe.strips.beta.mute = false;
  recipe.strips.connectivity.mute = false;
  recipe.strips.theta.gain = 0.7;
  recipe.reference = 'linked-mastoid';
  const warm = render(recipe, 'alpha');
  const cold = createMixer()(parseRecipe(JSON.parse(JSON.stringify(recipe))), 'alpha');
  equal(warm.mix, cold.mix);
  equal(warm.source, cold.source);
  equal(warm.original, cold.original);
  const reset = render(preset('rem', 11, 'contralateral'), 'alpha');
  equal(reset.mix, original.mix);
  equal(reset.source, original.source);
});

test('N2 Auto preserves event positions and empty epochs; manual density controls the exact count', () => {
  const render = createMixer();
  for (const seed of [2, 6]) {
    const recipe = preset('n2', seed, 'as-generated');
    const params = recipe.strips.spindles.params;
    const native = render(recipe, 'spindles');
    const expected = composeState(seed, 'n2', N, FS, releasedOptions()).events
      .filter(e => e.type === 'spindle_slow' || e.type === 'spindle_fast')
      .map(e => e.projection.startSample / FS).sort((a, b) => a - b);
    assert.equal(expected.length, seed === 2 ? 2 : 0);
    assert.deepEqual(native.starts, expected);
    assert.deepEqual(native.spindleOnsets, expected.map(time => time * FS));
    assert.equal(active(native.source), !!expected.length);
    params.shift = 1;
    params.duration = 1.5;
    const edited = render(recipe, 'spindles');
    assert.deepEqual(edited.starts, expected);
    if (expected.length) assert.notDeepEqual(edited.source[0], native.source[0]);
    checkSum(edited.mix, [1, native.mix], [-1, native.source], [1, edited.source]);
    params.density = 12;
    const manual = render(recipe, 'spindles');
    assert.equal(manual.starts.length, 12 * SECONDS / 60);
    assert.ok(manual.starts.every(t => t >= 0 && t < SECONDS));
    assert.ok(active(manual.source));
    checkSum(manual.mix, [1, native.mix], [-1, native.source], [1, manual.source]);
    const other = render(recipe, 'events');
    assert.deepEqual(other.starts, []);
    assert.deepEqual(other.spindleOnsets, manual.starts.map(time => time * FS));
    params.duration = 1;
    params.shift = 0;
    assert.deepEqual(render(recipe, 'spindles').starts, manual.starts);
    params.density = 0;
    // Reusing an untouched recording must not expose the prior manual train.
    assert.deepEqual(render(recipe, 'events').spindleOnsets, expected.map(time => time * FS));
    const restored = render(recipe, 'spindles');
    equal(restored.mix, native.mix);
    equal(restored.source, native.source);
    assert.deepEqual(restored.starts, expected);
  }
});

test('mixed spindle onsets honor clip boundaries and exclude muted source previews', () => {
  const render = createMixer();
  const recipe = preset('n2', 2, 'as-generated');
  const samples = render(recipe, 'theta').spindleOnsets;
  assert.equal(samples.length, 2);
  recipe.timeline = { seconds: SECONDS, markers: [], clips: [
    { track: 'spindles', start: samples[0]!, end: samples[1]!, from: 1, to: 1, fade: 0 },
  ] };
  assert.deepEqual(render(recipe, 'blink').spindleOnsets, [samples[0]]);
  recipe.strips.spindles.mute = true;
  const muted = render(recipe, 'spindles');
  assert.deepEqual(muted.starts, [samples[0]! / FS]);
  assert.deepEqual(muted.spindleOnsets, []);
});

test('recipe parser accepts complete edits and rejects unknown keys, bad values and missing fields', () => {
  const recipe = preset('n3', 0xffff_ffff, 'laplacian');
  const { strips } = recipe;
  strips.delta.params.delay = -245;
  strips.spindles.params.density = 24;
  strips.alpha.mute = false;
  strips.alpha.solo = true;
  strips.alpha.gain = 2.35;
  const restored = parseRecipe(JSON.parse(JSON.stringify(recipe)));
  assert.deepEqual(restored, recipe);
  assert.notEqual(restored.strips.alpha.params, strips.alpha.params);
  for (const change of [
    { schema: 'unrecognized' }, { state: 'bad' }, { reference: 'toString' },
    { seed: -1 }, { seed: 2 ** 32 }, { seed: 0.5 }, { seed: '1' },
    { extra: true }, { strips: [] }, { strips: { ...strips, extra: {} } },
  ]) assert.throws(() => parseRecipe({ ...recipe, ...change }));
  for (const change of [
    { gain: Infinity }, { gain: 0.33 }, { gain: -1 }, { gain: 3.05 }, { gain: '1' },
    { mute: true }, { solo: 1 }, { params: {} }, { params: null }, { extra: true },
    ...[NaN, '10', 10.01, 15].map(hz => ({ params: { ...strips.alpha.params, hz } })),
    { params: { ...strips.alpha.params, unexpected: 5 } },
  ]) assert.throws(() => parseRecipe({
    ...recipe, strips: { ...strips, alpha: { ...strips.alpha, ...change } },
  }));
});
