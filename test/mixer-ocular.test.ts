import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { ocular } from '../src/mixer/artifacts/ocular.ts';
import { FS, N, SECONDS, type Signals } from '../src/mixer/model.ts';

const blink = { rate: 12, width: 300, uv: 100 };
const gaze = { rate: 8, hold: 500, uv: 50, direction: 0 };
const seed = 2403;
const lead = (signals: Signals, label: string) => signals[ALL_CHANNELS.indexOf(label)]!;

test('blinks rise rapidly and recover more slowly with maximal voltage at both frontopolar leads', () => {
  const { signals, spans } = ocular('blink', seed, blink);
  const front = lead(signals, 'Fp1');
  assert.deepEqual(front, lead(signals, 'Fp2'));
  assert.ok(Math.max(...lead(signals, 'Fz')) > Math.max(...lead(signals, 'Cz')));
  assert.ok(Math.max(...lead(signals, 'Cz')) > Math.max(...lead(signals, 'O1')));
  assert.ok(signals.every(row => row.every(x => x >= 0 && x <= blink.uv)));
  for (const { start, end } of spans) {
    assert.equal(end - start, Math.round(FS * blink.width / 1000));
    const wave = front.subarray(start, end);
    const peak = wave.indexOf(blink.uv);
    assert.ok(peak > 0 && peak < wave.length / 2);
    for (let i = 1; i < wave.length; i++) {
      assert.ok(i <= peak ? wave[i]! > wave[i - 1]! : wave[i]! < wave[i - 1]!);
    }
  }
});

test('saccades reverse polarity across hemispheres and alternate without changing event timing', () => {
  const alternate = ocular('saccade', seed, gaze);
  const right = ocular('saccade', seed, { ...gaze, direction: 1 });
  const left = ocular('saccade', seed, { ...gaze, direction: -1 });
  assert.deepEqual(alternate.spans, right.spans);
  assert.deepEqual(left.spans, right.spans);
  const f8 = lead(right.signals, 'F8');
  assert.ok(f8.every((x, i) => x >= 0 && x === -lead(right.signals, 'F7')[i]!));
  assert.ok(lead(right.signals, 'Fz').every(x => x === 0));
  assert.ok(Math.max(...f8) > Math.max(...lead(right.signals, 'O2')));
  right.signals.forEach((row, c) => assert.ok(row.every((x, i) => x === -left.signals[c]![i]!)));
  let previous = 0;
  for (const { start, end } of right.spans) {
    assert.equal(f8.slice(start, end).filter(x => x === gaze.uv).length, FS * gaze.hold / 1000);
    const current = Math.sign(lead(alternate.signals, 'F8')[start]!);
    assert.ok(previous === 0 || current === -previous);
    previous = current;
  }
});

test('ocular edits preserve onset samples and produce bounded, disjoint half-open event spans', () => {
  for (const [id, defaults, duration] of [
    ['blink', blink, { width: 600 }],
    ['saccade', gaze, { hold: 1200 }],
  ] as const) {
    const native = ocular(id, seed, defaults);
    assert.notDeepEqual(ocular(id, seed + 1, defaults).spans, native.spans);
    for (const rate of [2, 12, 40]) {
      const original = ocular(id, seed, { ...defaults, rate });
      const edited = ocular(id, seed, { ...defaults, rate, ...duration, uv: 250 });
      const { spans, signals } = edited;
      assert.equal(spans.length, rate * SECONDS / 60);
      assert.equal(signals.length, ALL_CHANNELS.length);
      assert.deepEqual(spans.map(e => e.start), original.spans.map(e => e.start));
      const mask = new Uint8Array(N);
      let previous = 0;
      for (const { start, end } of spans) {
        assert.ok(start >= previous && end > start && end <= N);
        mask.fill(1, start, end);
        previous = end;
      }
      for (const row of signals) {
        assert.equal(row.length, N);
        assert.ok(row.every((x, i) => Number.isFinite(x) && (mask[i] || x === 0)));
      }
      const strongest = lead(signals, id === 'blink' ? 'Fp1' : 'F8');
      assert.ok(strongest.every((x, i) => Boolean(x) === Boolean(mask[i])));
    }
    assert.deepEqual(ocular(id, seed, defaults), native);
  }
});
