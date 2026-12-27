import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyReference } from '../src/analysis/referencing.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { ALL_CHANNELS, CHANNELS } from '../src/core/generators/projection.ts';
import { releasedOptions } from '../src/core/release.ts';
import { generateArtifact } from '../src/mixer/artifacts/render.ts';
import { createMixer, type ArtifactInfo } from '../src/mixer/engine.ts';
import { ARTIFACTS, FS, IDS, N, parseRecipe, preset, SCHEMA, SECONDS,
  type Recipe, type Signals } from '../src/mixer/model.ts';

function identical(a: Signals, b: Signals): boolean {
  return a.length === b.length && a.every((row, c) =>
    row.length === N && Buffer.from(row.buffer).equals(Buffer.from(b[c]!.buffer)));
}

function assertSum(actual: Signals, ...parts: Signals[]) {
  let error = 0;
  for (const [c, row] of actual.entries()) {
    const sum = new Float64Array(N);
    for (const part of parts) {
      const x = part[c]!;
      for (let i = 0; i < N; i++) sum[i] = sum[i]! + x[i]!;
    }
    for (let i = 0; i < N; i++) error = Math.max(error, Math.abs(row[i]! - sum[i]!));
  }
  assert.ok(error < 1e-9, `Largest sample error ${error} uV`);
}

test('muted previews and bypass preserve the original, including when a contaminant is soloed', () => {
  const render = createMixer();
  const recipe = preset('wake_ec', 21, 'average');
  const original = render(recipe, 'alpha');
  const { blink, alpha } = recipe.strips;
  blink.params.rate = 20;
  const off = render(recipe, 'blink');
  assert.ok(off.neutral && !off.artifact!.active);
  assert.ok(identical(off.mix, original.original));
  assert.equal(off.artifact!.spans.length, 10);
  assert.deepEqual(off.annotations, []);
  blink.mute = false;
  const on = render(recipe, 'blink');
  assert.ok(!on.neutral && on.artifact!.active);
  assert.ok(identical(off.source, on.source));
  assertSum(on.mix, original.mix, on.source);
  blink.solo = true;
  assertSum(render(recipe, 'alpha').mix, on.source);
  recipe.bypass = true;
  const bypassed = render(recipe, 'blink');
  assert.ok(bypassed.neutral && !bypassed.artifact!.active);
  assert.ok(identical(bypassed.mix, original.original));
  assert.deepEqual(bypassed.added, []);
  assert.deepEqual(bypassed.annotations, []);
  alpha.solo = true;
  assertSum(render(recipe, 'blink').mix, original.source);
  recipe.bypass = false;
  const both = render(recipe, 'alpha');
  assertSum(both.mix, original.source, on.source);
  assert.ok(identical(both.original, original.original));
  assert.ok(identical(both.source, original.source));
});

test('inserts add to the edited mix before referencing, including a fault at A1', () => {
  const render = createMixer();
  const recipe = preset('wake_ec', 15, 'as-generated');
  const { alpha, recording, pop, saccade } = recipe.strips;
  alpha.params.hz = 11.5;
  alpha.gain = 1.5;
  recording.mute = true;
  pop.params.lead = ALL_CHANNELS.indexOf('A1');
  pop.gain = 1.75;
  pop.mute = saccade.mute = false;
  const raw = generateArtifact('pop', recipe.artifactSeed, pop.params, { ecg: new Float64Array(), rPeaks: [] });
  const fault = raw.signals.map(row => row.map(x => x * pop.gain));
  for (const reference of ['as-generated', 'average', 'linked-mastoid', 'contralateral'] as const) {
    recipe.reference = reference;
    recipe.bypass = true;
    const clean = render(recipe, 'alpha');
    assert.ok(!clean.neutral && !identical(clean.mix, clean.original));
    recipe.bypass = false;
    const contaminated = render(recipe, 'alpha');
    const eye = render(recipe, 'saccade');
    const mastoid = render(recipe, 'pop');
    assert.deepEqual(contaminated.annotations, [eye.artifact, mastoid.artifact]);
    assert.deepEqual(mastoid.artifact!.spans, raw.spans);
    assertSum(mastoid.source, applyReference(fault, reference).channels);
    assertSum(contaminated.mix, clean.mix, eye.source, mastoid.source);
    assert.ok(identical(contaminated.source, clean.source));
    assert.ok(identical(contaminated.original, clean.original));
    const affected = mastoid.source.filter(row => row.some(Boolean)).length;
    if (reference === 'linked-mastoid') assert.equal(affected, CHANNELS.length);
    else if (reference === 'contralateral') assert.ok(affected > 0 && affected < CHANNELS.length);
    else assert.equal(affected, 0);
    recipe.bypass = true;
    assert.ok(identical(render(recipe, 'alpha').mix, clean.mix));
  }
});

function checkIntervals(info: ArtifactInfo, source: Signals, recipe: Recipe) {
  const { id, spans } = info;
  if (id === 'ecg') return; // R markers describe a continuous waveform.
  if (id === 'mains' || id === 'drift') return assert.deepEqual(spans, []);
  assert.equal(spans.length, recipe.strips[id].params.rate! * SECONDS / 60);
  let previous = 0;
  for (const { start, end } of spans) {
    assert.ok(start >= previous && end > start && end <= N);
    assert.ok(source.some(row => row.subarray(start, end).some(Boolean)));
    for (const row of source) assert.ok(!row.subarray(previous, start).some(Boolean));
    previous = end;
  }
  for (const row of source) assert.ok(!row.subarray(previous).some(Boolean));
}

test('artifact timing and samples survive other edits, EEG reseeding moves only cardiac pickup', () => {
  const render = createMixer();
  const r = preset('n2', 23, 'as-generated');
  r.artifactSeed = 171;
  r.strips.ecg.params.delay = 125;
  const preview = ARTIFACTS.map(id => render(r, id).source);
  for (const id of ARTIFACTS) r.strips[id].mute = false;
  const all = render(r, 'theta');
  assert.deepEqual(all.added, ARTIFACTS);
  assertSum(all.mix, all.original, ...preview);
  for (const [i, id] of ARTIFACTS.entries()) {
    const selected = render(r, id);
    assert.deepEqual(selected.artifact, all.annotations[i]);
    assert.ok(identical(preview[i]!, selected.source), id);
    checkIntervals(selected.artifact!, selected.source, r);
  }
  r.strips.blink.params.rate = 30;
  for (const [i, id] of ARTIFACTS.entries()) {
    assert.equal(identical(preview[i]!, render(r, id).source), id !== 'blink', id);
  }
  r.strips.blink.params.rate = 12;
  r.seed++;
  const next = composeState(r.seed, r.state, N, FS, releasedOptions());
  const picked = render(r, 'ecg');
  const delay = Math.round(r.strips.ecg.params.delay! * FS / 1000);
  assert.deepEqual(picked.artifact!.spans, next.rPeaks.map(t => Math.round(t * FS) + delay)
    .filter(start => start < N).map(start => ({ start, end: start + 1 })));
  const expected = generateArtifact('ecg', r.artifactSeed, r.strips.ecg.params, next);
  assert.ok(identical(picked.source, applyReference(expected.signals, r.reference).channels));
  for (const [i, id] of ARTIFACTS.entries()) {
    assert.equal(identical(preview[i]!, render(r, id).source), id !== 'ecg', id);
  }
  r.artifactSeed++;
  assert.ok(identical(picked.source, render(r, 'ecg').source));
  assert.ok(identical(picked.original, render(r, 'theta').original));
  for (const [i, id] of ARTIFACTS.entries()) {
    if (id !== 'ecg') assert.ok(!identical(preview[i]!, render(r, id).source), id);
  }
  // A fresh generator must agree with a warm cache even when the seed keys differ.
  assert.ok(identical(render(r, 'theta').mix, createMixer()(parseRecipe(r), 'theta').mix));
});

/** Independent sinusoidal projection over a whole number of mains cycles. */
function amplitude(x: Float64Array, hz: number): number {
  let re = 0, im = 0;
  for (const [i, value] of x.entries()) {
    const angle = 2 * Math.PI * hz * i / FS;
    re += value * Math.cos(angle);
    im += value * Math.sin(angle);
  }
  return 2 * Math.hypot(re, im) / x.length;
}

test('default mains reproduce the released pickup and the second harmonic has its own amplitude', () => {
  const r = preset('n1', 399, 'as-generated');
  const clean = composeState(r.seed, r.state, N, FS, releasedOptions());
  const noisy = composeState(r.seed, r.state, N, FS, releasedOptions({ lineNoise: true }));
  const params = r.strips.mains.params;
  const pickup = generateArtifact('mains', r.artifactSeed, params, clean);
  assertSum(noisy.channels, clean.channels, pickup.signals);
  for (const hz of [50, 60]) {
    const pure = generateArtifact('mains', r.artifactSeed, { ...params, hz }, clean);
    const rich = generateArtifact('mains', r.artifactSeed, { ...params, hz, harmonic: 35 }, clean);
    for (const c of [0, 5, ALL_CHANNELS.indexOf('A2')]) {
      const row = rich.signals[c]!;
      const fundamental = amplitude(pure.signals[c]!, hz);
      assert.ok(fundamental > 0);
      assert.ok(amplitude(pure.signals[c]!, 2 * hz) < 1e-10);
      assert.ok(Math.abs(amplitude(row, hz) - fundamental) < 1e-10);
      assert.ok(Math.abs(amplitude(row, 2 * hz) / fundamental - 0.35) < 1e-10);
      assert.ok(amplitude(row, hz === 50 ? 60 : 50) < 1e-10);
    }
  }
});

test('v1 migration preserves legacy source edits exactly and v2 rejects malformed controls', () => {
  const old = {
    schema: 'eeg-source-mixer-v1', reference: 'linked-mastoid', state: 'wake_ec', seed: 572,
    strips: {
      alpha: { gain: 1.4, mute: false, solo: false, params: { hz: 11.2, bandwidth: 0.7, burst: 20 } },
      beta: { gain: 1, mute: true, solo: false, params: { hz: 20, focus: 0 } },
      theta: { gain: 1, mute: true, solo: false, params: { hz: 5.5, focus: 0 } },
      delta: { gain: 1, mute: true, solo: false, params: { hz: 1.25, delay: 0 } },
      spindles: { gain: 1, mute: true, solo: false, params: { density: 4, duration: 1, shift: 0 } },
      events: { gain: 1, mute: true, solo: false, params: {} },
      background: { gain: 1, mute: false, solo: false, params: { exponent: 0.85, knee: 2.9999852237025557, offset: 0 } },
      infra: { gain: 1, mute: false, solo: false, params: { hz: 0, depth: 0.4 } },
      connectivity: { gain: 1, mute: true, solo: false, params: { hz: 10, sync: 80, lag: 45, strength: 60 } },
      recording: { gain: 1, mute: false, solo: false, params: {} },
    },
  };
  const migrated = parseRecipe(old);
  assert.equal(migrated.schema, SCHEMA);
  assert.equal(migrated.artifactSeed, old.seed);
  assert.equal(migrated.bypass, false);
  for (const id of IDS) assert.deepEqual(migrated.strips[id], old.strips[id]);
  for (const id of ARTIFACTS) assert.ok(migrated.strips[id].mute && !migrated.strips[id].solo);
  assert.throws(() => parseRecipe({ ...old, bypass: false }));
  assert.throws(() => parseRecipe({ ...old, strips: migrated.strips }));
  const v2 = structuredClone(migrated);
  v2.artifactSeed = 0xffff_ffff;
  v2.bypass = true;
  v2.strips.pop.mute = false;
  v2.strips.pop.params.lead = ALL_CHANNELS.indexOf('A2');
  assert.deepEqual(parseRecipe(JSON.parse(JSON.stringify(v2))), v2);
  for (const change of [
    { bypass: 1 }, { artifactSeed: -1 }, { artifactSeed: 2 ** 32 }, { artifactSeed: '42' },
    { artifactSeed: 0.3 }, { strips: old.strips }, { schema: old.schema },
  ]) assert.throws(() => parseRecipe({ ...v2, ...change }));
  for (const [id, invalid] of [
    ['mains', { hz: 55 }], ['mains', { harmonic: 101 }], ['blink', { rate: 7 }],
    ['drift', { lead: ALL_CHANNELS.length }], ['emg', { duration: 135 }],
    ['saccade', { direction: 0.5 }], ['contact', { uv: NaN }], ['pop', { extra: 3 }],
    ['ecg', { delay: -5 }], ['pop', { decay: null }],
  ] as const) {
    const row = v2.strips[id];
    const changed = { ...row, params: { ...row.params, ...invalid } };
    assert.throws(() => parseRecipe({ ...v2, strips: { ...v2.strips, [id]: changed } }));
  }
});
