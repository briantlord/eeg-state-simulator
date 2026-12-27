import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Rng } from '../src/core/rng/xoshiro128pp.ts';
import { fitIca, projectIca } from '../src/lab/ica.ts';
import type { Signals } from '../src/mixer/model.ts';

const n = 7680;
const mean = (row: Float64Array) => row.reduce((total, v) => total + v, 0) / row.length;

function corr(a: Float64Array, b: Float64Array) {
  const a0 = mean(a), b0 = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! - a0, y = b[i]! - b0;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return ab / Math.sqrt(aa * bb);
}

function sum(a: Signals, b: Signals) {
  return a.map((row, c) => row.map((v, i) => v + b[c]![i]!));
}

function close(a: Signals, b: Signals) {
  let max = 0;
  assert.equal(a.length, b.length);
  for (const [c, row] of a.entries()) {
    assert.equal(row.length, b[c]!.length);
    for (let i = 0; i < row.length; i++) max = Math.max(max, Math.abs(row[i]! - b[c]![i]!));
  }
  assert.ok(max < 1e-9, 'Maximum projection error ' + max);
}

test('FastICA separates unknown sources, preserving channel means and exact identity with no exclusions', () => {
  const rng = Rng.substream(55, 'test/mixing');
  const sources = [
    Float64Array.from({ length: n }, () => rng.uniform(-1, 1)),
    Float64Array.from({ length: n }, () => rng.exponential(1)),
    Float64Array.from({ length: n }, () => rng.nextFloat() < 0.1 ? rng.normal() : 0),
  ];
  const neural = [[1, 2], [3, -1], [1, 1]].map(([u, v]) =>
    sources[0]!.map((x, i) => x * u! + v! * sources[1]![i]! + 10));
  const artifact = [2, -2, 4].map(gain => sources[2]!.map(v => v * gain));
  const observed = sum(neural, artifact);
  const snapshot = structuredClone(observed);
  const fit = fitIca(observed);
  assert.equal(fit.components.length, 3);
  assert.ok(fit.components.every(c => c.converged));
  for (const source of sources) {
    assert.ok(fit.components.some(c => Math.abs(corr(source, c.activation)) > 0.985));
  }
  assert.deepEqual(fit, fitIca(observed));
  const passthrough = projectIca(fit, observed, []);
  assert.deepEqual(passthrough, observed);
  assert.notEqual(passthrough[0], observed[0]);
  const index = fit.components.findIndex(c => Math.abs(corr(sources[2]!, c.activation)) > 0.985);
  const cleaned = projectIca(fit, observed, [index]);
  for (const [c, row] of cleaned.entries()) {
    assert.ok(Math.abs(mean(row) - mean(observed[c]!)) < 1e-10);
    assert.ok(corr(row, neural[c]!) > 0.99);
  }
  close(cleaned, sum(projectIca(fit, neural, [index]), projectIca(fit, artifact, [index])));
  close(cleaned, projectIca(fit, observed, [index, index]));
  close(projectIca(fit, observed, [0, 1, 2]), observed.map(row => new Float64Array(n).fill(mean(row))));
  assert.deepEqual(observed, snapshot);
});

test('an exactly symmetric sum and difference mix does not stop at the PCA axes', () => {
  const fit = fitIca([Float64Array.of(-2, 0, 0, 2), Float64Array.of(0, -2, 2, 0)]);
  assert.equal(fit.components.length, 2);
  for (const row of [Float64Array.of(-1, -1, 1, 1), Float64Array.of(-1, 1, -1, 1)]) {
    assert.ok(fit.components.some(c => Math.abs(corr(row, c.activation)) > 0.999));
  }
});

test('average reference, rank-one and constant signals give the expected numerical rank', () => {
  const rng = Rng.substream(61, 'test/average');
  const raw = Array.from({ length: 19 }, () => Float64Array.from({ length: 512 }, () => rng.uniform(-1, 1)));
  const average = raw[0]!.map((_, i) => raw.reduce((total, row) => total + row[i]!, 0) / raw.length);
  const referenced = raw.map(row => row.map((x, i) => x - average[i]!));
  const fit = fitIca(referenced);
  assert.equal(fit.components.length, 18);
  close(projectIca(fit, referenced, fit.components.map((_, i) => i)),
    referenced.map(row => new Float64Array(row.length).fill(mean(row))));
  const rankOne = raw.map((_, c) => raw[0]!.map(x => c * x));
  const one = fitIca(rankOne);
  assert.equal(one.components.length, 1);
  assert.equal(one.components[0]!.converged, true);
  const flat = [new Float64Array(n), new Float64Array(n).fill(0.1)];
  const none = fitIca(flat);
  assert.equal(none.components.length, 0);
  assert.deepEqual(projectIca(none, flat, []), flat);
  assert.throws(() => projectIca(one, rankOne, [1]), /index/);
  assert.throws(() => projectIca(one, flat, [0]), /channel/);
  assert.throws(() => fitIca([Float64Array.of(NaN, 0)]), /finite/);
  assert.throws(() => fitIca([Float64Array.of(1), Float64Array.of(1, 2)]), /aligned/);
});
