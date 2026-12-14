import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { createLab } from '../src/lab/engine.ts';
import { EXAMPLES, example, experiment, parseExperiment, type Example, type Result } from '../src/lab/model.ts';
import { createMixer } from '../src/mixer/engine.ts';
import { FS, N, preset, type Signals } from '../src/mixer/model.ts';

function exact(a: Signals, b: Signals) {
  assert.equal(a.length, CHANNELS.length);
  assert.equal(b.length, a.length);
  for (const [c, row] of a.entries()) {
    assert.equal(row.length, N);
    assert.ok(Buffer.from(row.buffer).equals(Buffer.from(b[c]!.buffer)), CHANNELS[c]);
  }
}

function close(actual: number | null, expected: number, tolerance = 1e-9) {
  assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}

/** Verify arrays at all original sample positions, including rejected intervals. */
function assertSum(actual: Signals, ...parts: Signals[]) {
  let error = 0;
  for (const [c, row] of actual.entries()) {
    const sum = new Float64Array(N);
    for (const part of parts) {
      const term = part[c]!;
      for (let i = 0; i < N; i++) sum[i] = sum[i]! + term[i]!;
    }
    for (let i = 0; i < N; i++) error = Math.max(error, Math.abs(row[i]! - sum[i]!));
  }
  close(error, 0);
}

function matched(r: Result) {
  assertSum(r.processed, r.target, r.error);
  assertSum(r.error, r.residual, r.distortion);
}

test('defaults exactly reproduce the edited mixer, with recording retained or counted as noise', () => {
  const render = createMixer(), run = createLab();
  const recipe = preset('wake_ec', 39, 'contralateral');
  recipe.strips.alpha.params.hz = 11.5;
  recipe.strips.recording.gain = 1.75;
  recipe.strips.blink.mute = false;
  const mix = render(recipe, 'blink');
  const e = experiment(recipe);
  recipe.bypass = true;
  const underlying = render(recipe, 'recording');
  recipe.strips.recording.mute = true;
  const neural = render(recipe, 'alpha');

  const r = run(e);
  assert.deepEqual(r.added, ['blink']);
  assert.equal(r.recording, true);
  exact(r.contaminated, mix.mix);
  exact(r.processed, mix.mix);
  exact(r.target, underlying.mix);
  assertSum(r.error, mix.source);
  assert.equal(r.retained, N);
  assert.equal(r.overall.before, r.overall.after);
  assert.equal(r.overall.distortion, 0);
  assert.equal(r.overall.neuralChange, 0);
  matched(r);

  e.settings.target = 'neural';
  const n = run(e);
  exact(n.processed, r.processed);
  exact(n.target, neural.mix);
  assertSum(n.residual, mix.source, underlying.source);
  matched(n);
  e.recipe.strips.recording.mute = true;
  const muted = run(e);
  assert.equal(muted.recording, false);
  exact(muted.target, neural.mix);
  assertSum(muted.error, mix.source);
});

test('a soloed artifact has zero underlying EEG and bypass restores the original sources', () => {
  const run = createLab();
  const e = experiment(preset('n2', 47, 'average'));
  const original = run(e);
  const { pop, recording } = e.recipe.strips;
  pop.mute = false;
  pop.solo = true;
  const isolated = run(e);
  assert.equal(isolated.recording, false);
  assert.ok(isolated.overall.before! > 0);
  assert.equal(isolated.overall.relativeChange, null);
  assert.equal(isolated.overall.lostEnergy, null);
  assertSum(isolated.target);
  assertSum(isolated.residual, isolated.contaminated);
  e.settings.target = 'neural';
  assertSum(run(e).target);
  recording.solo = true;
  const pair = run(e);
  assert.equal(pair.recording, true);
  assertSum(pair.target);
  e.settings.target = 'underlying';
  const recordingTarget = run(e);
  assertSum(pair.contaminated, isolated.contaminated, recordingTarget.target);
  assertSum(recordingTarget.residual, isolated.contaminated);
  recording.solo = false;
  e.recipe.bypass = true;
  const bypass = run(e);
  exact(bypass.processed, original.processed);
  exact(bypass.target, original.target);
  assert.deepEqual(bypass.added, []);
});

test('a matched notch removes the known line, while the clean control exposes filter distortion', () => {
  const run = createLab();
  const control = example('control');
  const raw = run(control);
  assert.equal(raw.overall.before, 0);
  assert.equal(raw.overall.after, 0);
  control.settings.filters.notch = 60;
  const clean = run(control);
  assert.equal(clean.overall.residual, 0);
  assert.ok(clean.overall.distortion! > 0);
  assert.equal(clean.overall.distortion, clean.overall.after);
  const line = example('blink');
  line.recipe.strips.blink.mute = true;
  const filtered = run(line);
  exact(filtered.target, raw.processed);
  exact(filtered.distortion, clean.error);
  exact(filtered.neuralChange, clean.neuralChange);
  assertSum(filtered.processed, clean.processed, filtered.residual);
  matched(filtered);
  // The reflected endpoints may retain a transient. The interior should be silent.
  for (const row of filtered.residual) {
    assert.ok(row.subarray(5 * FS, N - 5 * FS).every(x => Math.abs(x) < 1e-8));
  }
  assert.ok(filtered.overall.residual! < 0.1 * filtered.overall.before!);
  line.settings.filters.notch = 50;
  const wrong = run(line);
  assert.ok(wrong.overall.residual! > 0.95 * wrong.overall.before!);
  exact(wrong.contaminated, filtered.contaminated);
});

test('pre and post scores use the same retained samples and report rejected neural energy separately', () => {
  const run = createLab();
  const e = example('motion');
  e.settings.filters.lowpass = 40;
  const r = run(e);
  matched(r);
  e.settings.target = 'neural';
  const neural = run(e);
  exact(r.processed, neural.processed);
  exact(neural.distortion, r.neuralChange);
  assert.deepEqual(neural.rejected, r.rejected);
  const mask = new Uint8Array(N);
  const pad = Math.round(e.settings.padMs * FS / 1000);
  for (const row of r.processed) for (const [i, v] of row.entries()) {
    if (Math.abs(v) > e.settings.threshold) mask.fill(1, Math.max(0, i - pad), i + pad + 1);
  }
  assert.deepEqual(r.rejected, mask);
  const kept = mask.filter(v => !v).length;
  assert.equal(r.retained, kept);
  assert.ok(kept > 0 && kept < N);
  let totalBefore = 0, totalAfter = 0, totalEnergy = 0, totalLost = 0;
  for (const [c, target] of r.target.entries()) {
    let before = 0, after = 0;
    for (let i = 0; i < N; i++) {
      const energy = neural.target[c]![i]! ** 2;
      totalEnergy += energy;
      if (mask[i]) {
        totalLost += energy;
        continue;
      }
      before += (r.contaminated[c]![i]! - target[i]!) ** 2;
      after += (r.processed[c]![i]! - target[i]!) ** 2;
    }
    close(r.scores[c]!.before, Math.sqrt(before / kept));
    close(r.scores[c]!.after, Math.sqrt(after / kept));
    totalBefore += before;
    totalAfter += after;
  }
  close(r.overall.before, Math.sqrt(totalBefore / (kept * CHANNELS.length)));
  close(r.overall.after, Math.sqrt(totalAfter / (kept * CHANNELS.length)));
  close(r.overall.lostEnergy, totalLost / totalEnergy);
  e.settings.threshold = 1;
  const empty = run(e);
  assert.equal(empty.retained, 0);
  assert.ok(empty.rejected.every(Boolean));
  exact(empty.processed, r.processed);
  for (const score of [empty.overall, ...empty.scores]) {
    assert.deepEqual(score, { before: null, after: null, residual: null, distortion: null,
      neuralChange: null, relativeChange: null, lostEnergy: 1 });
  }
});

test('ICA is fit to observations alone and repeats exactly across scoring targets and cold replay', () => {
  const e = example('blink');
  e.recipe.reference = 'average';
  e.settings.ica = true;
  const run = createLab();
  const fit = run(e);
  assert.equal(fit.components.length, CHANNELS.length - 1);
  e.settings.excluded = [0];
  const edited = run(e);
  const first = fit.components[0]!;
  const removed = Array.from(first.map, scale => first.activation.map(x => scale * x));
  assertSum(fit.processed, edited.processed, removed);
  matched(edited);
  e.settings.target = 'neural';
  e.settings.threshold = 75;
  const fresh = createLab()(parseExperiment(JSON.parse(JSON.stringify(e))));
  const changed = run(e);
  for (const result of [changed, fresh]) {
    exact(result.processed, edited.processed);
    exact(result.neuralChange, edited.neuralChange);
    exact(result.distortion, edited.neuralChange);
    assert.equal(result.components.length, fit.components.length);
    for (const [i, ic] of result.components.entries()) {
      const previous = fit.components[i]!;
      assert.deepEqual(ic.map, previous.map);
      assert.deepEqual(ic.activation, previous.activation);
      assert.equal(ic.converged, previous.converged);
      assert.equal(ic.kurtosis, previous.kurtosis);
    }
    matched(result);
  }
  assert.deepEqual(changed.rejected, fresh.rejected);
  assert.deepEqual(changed.overall, fresh.overall);
  e.settings.excluded = [fit.components.length];
  assert.throws(() => run(e), /component/i);
});

test('experiment parser promotes mixer presets, round-trips examples and rejects invalid controls', () => {
  for (const name of Object.keys(EXAMPLES) as Example[]) {
    const e = example(name);
    assert.deepEqual(parseExperiment(JSON.parse(JSON.stringify(e))), e);
    assert.deepEqual(parseExperiment(e.recipe), experiment(e.recipe));
  }
  const sample = example('control');
  assert.throws(() => parseExperiment({ ...sample, schema: 'unknown' }));
  assert.throws(() => parseExperiment({ ...sample, extra: true }));
  assert.throws(() => parseExperiment({ ...sample, recipe: { ...sample.recipe, seed: -1 } }));
  const { settings } = sample;
  const canonical = parseExperiment({ ...sample, settings: { ...settings, ica: true, excluded: [4, 1] } });
  assert.deepEqual(canonical.settings.excluded, [1, 4]);
  for (const change of [
    { extra: 1 }, { threshold: -1 }, { threshold: '0' }, { threshold: NaN }, { threshold: 501 },
    { padMs: 1.5 }, { padMs: Infinity }, { padMs: 501 }, { target: 'observed' },
    { ica: 1 }, { excluded: [0] }, { ica: true, excluded: '1' },
    ...[[2, 2], [-1], [CHANNELS.length], [0.25], ['0']].map(excluded => ({ ica: true, excluded })),
    { filters: {} }, ...[{ notch: 55 }, { highpass: 3 }, { lowpass: 128 }, { extra: 1 }]
      .map(edit => ({ filters: { ...settings.filters, ...edit } })),
  ]) assert.throws(() => parseExperiment({ ...sample, settings: { ...settings, ...change } }));
});
