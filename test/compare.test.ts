import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, serveCompare, type Plan, type Response } from '../src/compare/engine.ts';
import { eventRecovery, sharedTimes, spectrum } from '../src/compare/metrics.ts';
import { fitIca, projectIca } from '../src/lab/ica.ts';
import { filterSignals } from '../src/lab/filters.ts';
import { defaults, example, type Example } from '../src/lab/model.ts';
import { createMixer } from '../src/mixer/engine.ts';
import { FS, N } from '../src/mixer/model.ts';

function plan(name: Example = 'blink'): Plan {
  const { recipe, settings } = example(name);
  return { recipe, a: defaults(), b: settings, trials: 1, source: 'alpha', lead: 0 };
}

function close(actual: number | null, expected: number, tolerance = 1e-9) {
  assert.ok(actual !== null && Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}

test('rejection alone cannot win a paired comparison by dropping difficult intervals', () => {
  const input = plan('motion');
  input.b.threshold = 30;
  const { row, trace } = [...compare(input)][0]!;
  assert.equal(row.a.retained, N);
  assert.ok(row.b.retained > 0 && row.b.retained < N / 2);
  assert.equal(row.common, row.b.retained);
  assert.equal(row.a.lostEnergy, 0);
  assert.ok(row.b.lostEnergy! > 0.5);
  assert.deepEqual(row.a.score, row.b.score);
  assert.equal(row.a.score.after, row.a.score.before);
  assert.deepEqual(row.a.spectrum, row.b.spectrum);
  assert.deepEqual(trace!.a, trace!.b);
  assert.equal(trace!.rejectedB.reduce((x, y) => x + (1 - y), 0), row.common);
  assert.equal(row.b.sourceRelative, 0);
});

test('disjoint masks leave no score and never promote a rejected sample to zero error', () => {
  const masks = sharedTimes(Uint8Array.of(1, 0, 1), Uint8Array.of(0, 1, 0), [{ start: 1, end: 2 }]);
  assert.equal(masks.common, 0);
  assert.deepEqual(masks.usable, []);
  const input = plan();
  input.b.threshold = 1;
  const { row } = [...compare(input)][0]!;
  assert.equal(row.common, 0);
  assert.equal(row.a.retained, N);
  assert.equal(row.b.lostEnergy, 1);
  assert.ok(row.events > 0 && row.usableEvents === 0);
  for (const arm of [row.a, row.b]) {
    assert.equal(arm.score.after, null);
    assert.equal(arm.sourceRelative, null);
    assert.deepEqual(arm.spectrum, { peak: null, power: null });
    assert.equal(arm.eventError, null);
    assert.equal(arm.timingMs, null);
  }
});

test('spectra use intact Hann windows and event timing preserves positions across gaps', () => {
  const n = 8 * FS;
  const a = new Uint8Array(n), b = new Uint8Array(n);
  b[4 * FS] = 1;
  const { windows, usable } = sharedTimes(a, b, [
    { start: 0, end: FS * 4 }, { start: FS * 4, end: FS * 5 }, { start: FS * 5, end: n },
  ]);
  assert.deepEqual(windows, [0]);
  assert.equal(usable.length, 2);
  const wave = Float64Array.from({ length: n }, (_, i) =>
    3 * Math.sin(2 * Math.PI * 10 * i / FS) + 2 * Math.cos(2 * Math.PI * 6 * i / FS));
  const alpha = spectrum(wave, windows);
  assert.equal(alpha.peak, 10);
  close(alpha.power, 4.5, 1e-6);
  assert.equal(spectrum(wave, windows, 'theta').peak, 6);
  close(spectrum(wave, windows, 'theta').power, 2, 1e-6);
  wave.fill(1e5, FS * 4);
  assert.deepEqual(spectrum(wave, windows), alpha);
  const x = new Float64Array(n), y = new Float64Array(n);
  x[0] = -2; y[1] = -2;
  x[n - 1] = 1; y[n - 4] = 1;
  y[4 * FS] = 1e9;
  const scores = eventRecovery(x, y, usable);
  close(scores.timingMs, 2 * 1000 / FS);
  close(scores.eventError, Math.sqrt(10 / (7 * FS)));
});

test('each B sweep value shares the same A and target, trial progress and independent seeds replay', () => {
  const input = plan();
  input.recipe.artifactSeed = 77;
  input.trials = 2;
  input.sweep = { parameter: 'notch', values: [0, 60] };
  const copy = structuredClone(input);
  const rows = [...compare(input)];
  assert.deepEqual(input, copy);
  assert.deepEqual(rows.map(r => [r.done, r.total, !!r.trace]), [
    [1, 4, true], [2, 4, false], [3, 4, false], [4, 4, false],
  ]);
  for (let i = 0; i < 2; i++) {
    const first = rows[i * 2]!.row, second = rows[i * 2 + 1]!.row;
    assert.equal(first.seed, input.recipe.seed + i);
    assert.equal(second.artifactSeed, 77 + i);
    assert.deepEqual(first.a, second.a);
    assert.deepEqual(first.a, first.b);
    assert.deepEqual(first.target, second.target);
    assert.equal(second.windows, 14);
    assert.equal(second.events, 6);
    assert.equal(second.usableEvents, 6);
    assert.ok(second.b.score.after! < second.a.score.after!);
    assert.ok(second.b.sourceChange! > 0);
  }
  assert.notEqual(rows[0]!.row.a.score.before, rows[2]!.row.a.score.before);
});

test('selected source distortion reuses the ICA fit learned on the observed signal', () => {
  const input = plan();
  input.b.ica = true;
  input.b.excluded = [0];
  const { row, trace } = [...compare(input)][0]!;
  const { source, mix } = createMixer()(input.recipe, input.source);
  const observed = filterSignals(mix, input.b.filters);
  const fit = fitIca(observed);
  const output = projectIca(fit, filterSignals(source, input.b.filters), [0]);
  let changed = 0, energy = 0;
  for (const [c, signal] of source.entries()) {
    for (const [i, v] of signal.entries()) {
      changed += (v - output[c]![i]!) ** 2;
      energy += v ** 2;
    }
  }
  assert.deepEqual(row.b.components, fit.components.length);
  assert.ok(changed > 0);
  close(row.b.sourceChange, Math.sqrt(changed / (source.length * N)));
  close(row.b.sourceRelative, Math.sqrt(changed / energy));
  assert.deepEqual(trace!.b, projectIca(fit, observed, [0])[input.lead]);
});

test('reject inconsistent targets, seed wrap, stale ICA exclusions and bad sweep values before publishing', () => {
  const input = plan();
  const invalid = (part: Partial<Plan>) => assert.throws(() => compare({ ...input, ...part }).next());
  invalid({ b: { ...input.b, target: 'neural' } });
  invalid({ recipe: { ...input.recipe, artifactSeed: 0xffffffff }, trials: 2 });
  invalid({ recipe: { ...input.recipe, seed: 0xffffffff }, trials: 2 });
  invalid({ trials: 21 });
  invalid({ sweep: { parameter: 'threshold', values: [0, 501] } });
  invalid({ sweep: { parameter: 'lowpass', values: [15, 15] } });
  const b = { ...input.b, ica: true, excluded: [0] };
  invalid({ trials: 2, b });
  invalid({ b, sweep: { parameter: 'notch', values: [0, 60] } });
  const replies: Response[] = [];
  const port = { onmessage: null, postMessage: (r: Response) => replies.push(r) } as Pick<Worker, 'onmessage'|'postMessage'>;
  serveCompare(port);
  port.onmessage!.call(port as Worker, { data: { revision: 4, plan: { ...input, trials: 2, b } } } as MessageEvent);
  assert.equal(replies.length, 1);
  const error = replies[0]!;
  assert.equal(error.revision, 4);
  assert.ok('error' in error && error.error.includes('rank'));
});

test('no source change reported for a muted preview and no event timing bias on a clean marked interval', () => {
  const input = plan('control');
  input.recipe.timeline = { seconds: 30, clips: [], markers: [{ sample: FS, label: 'onset' }] };
  input.source = 'beta';
  const { row } = [...compare(input)][0]!;
  assert.equal(row.events, 1);
  assert.equal(row.usableEvents, 1);
  assert.equal(row.a.timingMs, 0);
  assert.equal(row.a.eventError, 0);
  assert.equal(row.a.sourceChange, null);
  assert.equal(row.a.sourceRelative, null);
});

test('longer recordings include later clips and marker windows on the original sample clock', () => {
  const input = plan('control');
  input.recipe.strips.blink.mute = false;
  input.recipe.timeline = {
    seconds: 60,
    clips: [{ track: 'blink', start: 54 * FS, end: 55 * FS, from: 1, to: 1, fade: 0 }],
    markers: [{ sample: 42 * FS, label: 'probe' }],
  };
  const { row, trace } = [...compare(input)][0]!;
  assert.equal(row.samples, FS * 60);
  assert.equal(row.windows, 29);
  assert.equal(row.usableEvents, 2);
  assert.equal(row.events, 2);
  assert.ok(row.a.eventError! > 0);
  assert.equal(trace!.a.length, FS * 60);
  assert.deepEqual(trace!.a.slice(0, N), trace!.target.slice(0, N));
  assert.notDeepEqual(trace!.a.slice(N), trace!.target.slice(N));
});
