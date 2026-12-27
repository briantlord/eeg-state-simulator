import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLab, score, type LabContext } from '../src/lab/engine.ts';
import { readLabFile, report, sameExclusions, traceCsv } from '../src/lab/export.ts';
import { example } from '../src/lab/model.ts';
import { FS, N } from '../src/mixer/model.ts';

const decode = (value: unknown) => readLabFile(JSON.stringify(value));

test('late blinks contribute to recovery, rejection and CSV at 120 seconds', () => {
  const e = example('blink');
  e.recipe.strips.mains.mute = true;
  e.recipe.strips.blink.params.uv = 250;
  e.settings.filters.notch = 0;
  const n = 120 * FS;
  const start = n - FS;
  e.recipe.timeline = {
    seconds: 120,
    clips: [{ track: 'blink', start, end: n, from: 1, to: 1, fade: 0 }],
    markers: [{ sample: n - 1, label: 'Last sample' }],
  };
  const run = createLab();
  const full = run(e);
  assert.equal(full.retained, n);
  assert.equal(full.rejected.length, n);
  const fp = full.error[0]!;
  assert.equal(fp.length, n);
  assert.ok(fp.subarray(0, start).every(v => Math.abs(v) < 1e-9));
  assert.ok(fp.subarray(start).some(v => Math.abs(v) > 100));
  const rms = Math.sqrt(fp.reduce((sum, x) => sum + x * x, 0) / n);
  assert.ok(Math.abs(full.scores[0]!.after! - rms) < 1e-9);
  e.settings.threshold = 150;
  const cut = run(e);
  assert.ok(cut.retained < n && cut.retained > n - 2 * FS);
  assert.ok(cut.overall.lostEnergy! > 0);
  assert.equal(cut.overall.before, cut.overall.after);
  const csv = traceCsv(cut, 0).trimEnd().split('\n');
  assert.equal(csv.length, n + 1);
  assert.equal(csv[n]!.split(',')[1], String((n - 1) / FS));
  const gap = cut.rejected.indexOf(1);
  assert.ok(gap >= n - 2 * FS);
  assert.deepEqual(csv[gap + 1]!.split(',').slice(6), ['', '', '', '', '']);
  assert.throws(() => score({ ...cut, rejected: new Uint8Array(N) }, cut.target), /common recording length/);
  const saved = report(e, cut, 0);
  assert.equal(saved.sampleCount, n);
  assert.deepEqual(decode(saved).experiment, e);
  assert.throws(() => decode({ ...saved, app: '0.23.0' }));
  assert.throws(() => decode({ ...saved, sampleCount: N }));
  assert.throws(() => decode({ ...saved, fsHz: FS / 2 }));
  assert.equal(run(example('control')).retained, N);
});

test('ICA uses the full late activation and benchmarking retains the frozen fit after a new run', () => {
  const e = example('blink');
  e.recipe.strips.blink.solo = true;
  e.recipe.timeline = {
    seconds: 60, markers: [],
    clips: [{ track: 'blink', start: 57 * FS, end: 58 * FS, from: 1, to: 1, fade: 0 }],
  };
  e.settings.ica = true;
  e.settings.filters.notch = 0;
  e.settings.excluded = [0];
  const run = createLab();
  let context: LabContext | undefined;
  const result = run(e, captured => { context = captured; });
  const component = result.components[0]!;
  assert.equal(component.activation.length, 60 * FS);
  assert.ok(component.correlation! > 0.999999);
  assert.ok(context);
  assert.equal(context.fit!.components.length, 1);
  const saved = report(e, result, 0);
  assert.equal(saved.icaFit!.rank, 1);
  assert.deepEqual(saved.icaFit!.unconverged, []);
  assert.ok(sameExclusions(decode(saved), result));
  run(example('control'), next => assert.equal(next.fit, undefined));
  assert.deepEqual(context.apply(context.raw.mix), result.processed);
});

test('Phase 16 reports still require the original generator, length and exact ICA maps', () => {
  const e = example('blink');
  e.settings.ica = true;
  e.settings.excluded = [0];
  const data = createLab()(e);
  const { icaFit, ...file } = report(e, data, 0);
  const legacy = { ...file, app: '0.23.0' };
  assert.ok(sameExclusions(decode(legacy), data));
  assert.throws(() => decode({ ...legacy, app: '0.22.0' }));
  assert.throws(() => decode({ ...legacy, generator: 'unknown' }));
  assert.throws(() => decode({ ...legacy, sampleCount: 2 * N }));
  legacy.excludedMaps[0]![0] = legacy.excludedMaps[0]![0]! + 1e-8;
  assert.equal(sameExclusions(decode(legacy), data), false);
});
