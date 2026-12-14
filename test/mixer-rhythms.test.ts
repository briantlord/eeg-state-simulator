import assert from 'node:assert/strict';
import { test } from 'node:test';
import { magnitudeSpectrum } from '../src/core/dsp/fft.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { blank, FS, N, preset, type Signals } from '../src/mixer/model.ts';
import { connectivity, rhythm } from '../src/mixer/rhythms.ts';

const seed = 4567;
const settings = preset('wake_ec', seed, 'as-generated').strips;
const energy = (row: Float64Array) => row.reduce((sum, x) => sum + x * x, 0);
const power = (signals: Signals) => signals.reduce((sum, row) => sum + energy(row), 0);

function bandFraction(signals: Signals, hz: number, radius: number): number {
  const fftSize = 2 ** Math.ceil(Math.log2(N));
  let total = 0;
  let inBand = 0;
  for (const row of signals) {
    const padded = new Float64Array(fftSize);
    padded.set(row);
    for (const [k, amplitude] of magnitudeSpectrum(padded).entries()) {
      total += amplitude ** 2;
      if (Math.abs(k * FS / fftSize - hz) <= radius) inBand += amplitude ** 2;
    }
  }
  return inBand / total;
}

test('missing patches can be added and retuned without changing any existing patch', () => {
  const silent = blank();
  for (const [id, hz, radius] of [
    ['alpha', 13, 2], ['beta', 29, 5], ['theta', 8, 1.5], ['delta', 0.75, 0.25],
  ] as const) {
    const params = settings[id].params;
    const native = rhythm(id, seed, silent, params, 'wake_ec');
    const before = native.map(row => row.slice());
    assert.equal(rhythm(id, seed, native, params, 'wake_ec'), native);
    const edited = rhythm(id, seed, native, { ...params, hz }, 'wake_ec');
    assert.ok(bandFraction(edited, hz, radius) > 0.6, id);
    assert.ok(bandFraction(native, hz, radius) < 0.45, id);
    assert.deepEqual(native, before);
  }
  assert.equal(power(silent), 0);
});

test('alpha bandwidth changes peak concentration and extra burstiness expands the envelope', () => {
  const alpha = settings.alpha.params;
  const render = (bandwidth: number, burst = 0) =>
    rhythm('alpha', seed, blank(), { ...alpha, bandwidth, burst }, 'wake_ec');
  const narrow = render(0.2);
  const broad = render(4);
  assert.ok(bandFraction(narrow, 10, 1) > bandFraction(broad, 10, 1));
  const burst = render(0.2, 100);
  assert.ok(Math.abs(power(burst) / power(narrow) - 1) < 1e-12);
  const concentration = (signals: Signals) =>
    signals.reduce((sum, row) => sum + row.reduce((s, x) => s + x ** 4, 0), 0);
  assert.ok(concentration(burst) > concentration(narrow));
});

test('frontal balance redistributes power and signed posterior delay actually moves the signal', () => {
  const template = blank();
  const fp = ALL_CHANNELS.indexOf('Fp1');
  const occ = ALL_CHANNELS.indexOf('O1');
  for (const row of template) row[FS] = 1;
  for (const id of ['theta', 'beta'] as const) {
    for (const focus of [100, -100]) {
      const output = rhythm(id, seed, template, { ...settings[id].params, focus }, 'rem');
      assert.ok(Math.abs(power(output) - power(template)) < 1e-10);
      assert.equal(energy(output[focus > 0 ? occ : fp]!), 0);
    }
  }
  for (const delay of [250, -250]) {
    const output = rhythm('delta', seed, template, { ...settings.delta.params, delay }, 'n3');
    assert.equal(output[delay > 0 ? fp : occ]![FS], 1);
    assert.equal(output[delay > 0 ? occ : fp]![FS + FS / 4], 1);
    // At intermediate leads linear interpolation splits the impulse across two samples.
    for (const row of output) assert.equal(row.reduce((sum, x) => sum + x, 0), 1);
  }
});

function correlation(a: Signals, b: Signals, offset: number): number {
  let dot = 0;
  for (const [c, row] of a.entries()) {
    for (let i = 0; i < N - offset; i++) dot += row[i]! * b[c]![i + offset]!;
  }
  return dot / Math.sqrt(power(a) * power(b));
}

test('coupling null is lag-independent, full locking has signed phase, jitter reduces locking', () => {
  const render = (lag: number, sync = 100, strength = 100) =>
    connectivity(seed, { hz: 10, lag, sync, strength });
  assert.deepEqual(render(-45, 100, 0), render(90, 0, 0));
  // Opposite rotations cancel the source at every electrode, isolating the target.
  const target = (lag: number, sync = 100) => {
    const a = render(lag, sync);
    const b = render(lag - 180, sync);
    return a.map((row, c) => row.map((x, i) => (x - b[c]![i]!) / 2));
  };
  const aligned = target(0);
  const lagged = target(90);
  const samples = Math.round(FS / (4 * 10));
  assert.ok(correlation(aligned, lagged, samples) > 0.8);
  assert.ok(correlation(lagged, aligned, samples) < -0.8);
  assert.ok(Math.abs(correlation(aligned, target(0, 0), 0)) < 0.5);
  assert.deepEqual(render(90, 70), render(90, 70));
});
