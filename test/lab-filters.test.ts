import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterSignals, rejectionMask, type Filters } from '../src/lab/filters.ts';
import { FS, N } from '../src/mixer/model.ts';

const off: Filters = { highpass: 0, lowpass: 0, notch: 0 };
const sine = (hz: number) => Float64Array.from({ length: N },
  (_, i) => Math.sin(2 * Math.PI * i * hz / FS));

/** Measure amplitude in the middle ten seconds, away from the reflections. */
function response(filter: Filters, hz: number) {
  const output = filterSignals([sine(hz)], filter)[0]!;
  const middle = output.subarray(10 * FS, 20 * FS);
  return Math.sqrt(2 * middle.reduce((s, x) => s + x * x, 0) / middle.length);
}

test('lab filters reject frequencies outside the passband and preserve alpha', () => {
  const band = { highpass: 2, lowpass: 30, notch: 0 };
  assert.ok(response(band, 0.5) < 0.001);
  assert.ok(response(band, 90) < 0.001);
  assert.ok(Math.abs(response(band, 10) - 1) < 0.001);
  // Forward/backward application squares each cutoff's one-pass gain.
  for (const cutoff of [2, 30]) assert.ok(Math.abs(response(band, cutoff) - 0.5) < 1e-6);
  for (const notch of [50, 60]) {
    const f = { ...off, notch };
    assert.ok(response(f, notch) < 1e-9);
    assert.ok(response(f, 110 - notch) > 0.98);
    assert.ok(response(f, 10) > 0.999);
  }
});

test('lab filtering preserves additive decomposition including the edges and never mutates inputs', () => {
  const clean = sine(11).map(x => x + 7);
  const noise = sine(60).map((x, i) => 20 * x + (i === N - 5 ? 500 : 0));
  const sum = clean.map((x, i) => x + noise[i]!);
  const original = [clean, noise, sum];
  const snapshot = original.map(x => x.slice());
  const f = { highpass: 0.5, lowpass: 40, notch: 60 };
  const [a, b, y] = filterSignals(original, f);
  assert.ok(y!.every((v, i) => Math.abs(v - a![i]! - b![i]!) < 1e-8));
  assert.deepEqual(original, snapshot);
  const copy = filterSignals(original, off);
  assert.deepEqual(copy, snapshot);
  for (const [i, row] of copy.entries()) assert.notEqual(row.buffer, original[i]!.buffer);
  const constant = new Float64Array(N).fill(25);
  for (const highpass of [0, 0.5]) {
    const dc = filterSignals([constant], { ...f, highpass })[0]!;
    assert.ok(dc.every(x => Math.abs(x - (highpass ? 0 : 25)) < 1e-9));
  }
  const impulse = new Float64Array(N);
  impulse[N / 2] = 1;
  const pulse = filterSignals([impulse], f)[0]!;
  for (let d = 1; d < N / 2; d++) {
    assert.ok(Math.abs(pulse[N / 2 - d]! - pulse[N / 2 + d]!) < 1e-8);
  }
});

test('rejection uses the union of absolute crossings and clips symmetric padding at both ends', () => {
  const left = new Float64Array(22), right = left.slice();
  left[0] = -51;
  left[9] = 51;
  right[11] = -60;
  right[16] = 50;
  right[21] = 70;
  const channels = [left, right];
  assert.deepEqual(rejectionMask(channels, 0, 500), new Uint8Array(left.length));
  const indices = (mask: Uint8Array) => Array.from(mask.keys()).filter(i => mask[i]);
  assert.deepEqual(indices(rejectionMask(channels, 50, 0)), [0, 9, 11, 21]);
  assert.deepEqual(indices(rejectionMask(channels, 50, 8)),
    [0, 1, 2, 7, 8, 9, 10, 11, 12, 13, 19, 20, 21]);
  assert.ok(rejectionMask(channels, 50, 500).every(x => x === 1));
  assert.equal(right[11], -60);
});

test('invalid settings and malformed signals fail even with rejection and filtering disabled', () => {
  const valid = [sine(10)];
  for (const changes of [{ highpass: -1 }, { highpass: Infinity }, { lowpass: FS / 2 },
    { notch: 55 }, { notch: NaN }]) {
    assert.throws(() => filterSignals(valid, { ...off, ...changes }));
  }
  for (const bad of [NaN, Infinity, -1, 501]) {
    assert.throws(() => rejectionMask(valid, bad, 0));
    assert.throws(() => rejectionMask(valid, 0, bad));
  }
  for (const data of [[], [new Float64Array()], [...valid, new Float64Array(10)],
    [Float64Array.of(1, 2, NaN)], [Float64Array.of(Infinity)]]) {
    assert.throws(() => filterSignals(data, off));
    assert.throws(() => rejectionMask(data, 0, 0));
  }
});
