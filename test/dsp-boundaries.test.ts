import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { chiOverTime } from '../src/analysis/coupling.ts';
import { broadbandExponent, fitFixed, fitKnee, narrowbandExponent, welch } from '../src/analysis/psd.ts';
import { applyTimeVaryingTilt, designTilt } from '../src/core/filters/tilt.ts';

test('zero-hop Welch and tilt requests fail promptly even after block-duration rounding', () => {
  // A regression would freeze the Node test process, so give the calls their own timeout.
  const check = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { welch } from './src/analysis/psd.ts';
    import { applyTimeVaryingTilt } from './src/core/filters/tilt.ts';
    import { composeState } from './src/core/generators/compose.ts';
    const x = new Float64Array(2048);
    assert.throws(() => welch(x, 256, 1024, 1024), /noverlap/);
    for (const blockSamples of [1, 0, -1]) {
      assert.throws(() => applyTimeVaryingTilt(x, x, 256, {blockSamples}), /blockSamples/);
    }
    assert.throws(() => composeState(11, 'n3', 7680, 256, {
      chiModulation: true, tiltBlockS: 1.1 / 256,
    }), /blockSamples/);
  `], { encoding: 'utf8', timeout: 30_000 });
  assert.ifError(check.error);
  assert.equal(check.status, 0, check.stderr);
});

test('Welch rejects incomplete records, degenerate Hann windows and invalid overlaps', () => {
  assert.throws(() => welch(new Float64Array(1023)), /complete segment/);
  const x = new Float64Array(1024);
  for (const n of [-1, 0, 1, 2, 4.2, 6, 2 ** 30, NaN, Infinity]) {
    assert.throws(() => welch(x, 256, n, 0), /nperseg/);
  }
  for (const overlap of [-1, 0.5, 1025, NaN, Infinity]) {
    assert.throws(() => welch(x, 256, 1024, overlap), /noverlap/);
  }
  for (const fs of [-1, 0, NaN, Infinity, Number.MIN_VALUE, Number.MAX_VALUE]) {
    assert.throws(() => welch(x, fs), /sampling rate/);
  }
  x[3] = Number.NaN;
  assert.throws(() => welch(x), /finite samples/);
  x[3] = Number.MAX_VALUE;
  assert.throws(() => welch(x), /overflow/);
});

test('Welch accepts a single complete segment and preserves one-sided Hann normalization', () => {
  const x = Float64Array.of(0, 1, -1, 0);
  const { freqs, power } = welch(x, 4, 4, 0);
  assert.deepEqual(freqs, Float64Array.of(0, 1, 2));
  assert.ok(power[0]! < 1e-28);
  assert.ok(Math.abs(power[1]! - 0.5) < 1e-14);
  assert.ok(Math.abs(power[2]! - 0.5) < 1e-14);
  const twice = Float64Array.of(...x, ...x);
  assert.deepEqual(welch(twice, 4, 4, 0).power, power);
  assert.ok(welch(twice, 4, 4, 3).power.every(Number.isFinite));
});

test('exponent estimators reject invalid or unsupported fit data and zero-hop windows', () => {
  const silence = new Float64Array(1024);
  for (const exponent of [broadbandExponent, narrowbandExponent]) {
    assert.throws(() => exponent(silence), /positive-power bins/);
  }
  const freqs = Float64Array.of(0, 1, 2, 4);
  const power = Float64Array.of(0, 1, 1 / 4, 1 / 16);
  for (const fit of [fitFixed, fitKnee]) {
    assert.throws(() => fit({freqs, power}, 2, 1), /band edges/);
    assert.throws(() => fit({freqs, power: power.slice(1)}, 1, 4), /lengths/);
    assert.throws(() => fit({freqs, power: power.map(() => NaN)}, 1, 4), /spectral power/);
    assert.throws(() => fit({freqs: freqs.map(() => 0), power}, 1, 4), /frequencies/);
    assert.throws(() => fit({freqs, power}, 1, 1.5), /positive-power bins/);
  }
  assert.equal(fitFixed({freqs, power}, 1, 4).exponent, 2);
  assert.ok(Number.isFinite(fitKnee({freqs, power}, 1, 4).rSquared));
  assert.throws(() => chiOverTime(silence, 256, 2, 0.001), /positive sample hop/);
  assert.throws(() => chiOverTime(silence, 256, 0, 1), /supported window/);
});

test('tilt rejects invalid dimensions, sampling rates, data and unrepresentable coefficients', () => {
  const x = Float64Array.of(1, 0, -1);
  const empty = new Float64Array();
  assert.throws(() => applyTimeVaryingTilt(empty, empty), /lengths/);
  assert.throws(() => applyTimeVaryingTilt(x, x.slice(1)), /lengths/);
  for (const fs of [-1, 0, 90, Infinity, NaN]) {
    assert.throws(() => applyTimeVaryingTilt(x, x, fs), /Sampling rate/);
    assert.throws(() => designTilt(0, fs), /Sampling rate/);
  }
  for (const sample of [Infinity, NaN, -Infinity]) {
    const bad = Float64Array.of(0, sample, 0);
    assert.throws(() => applyTimeVaryingTilt(x, bad), /finite/);
    assert.throws(() => applyTimeVaryingTilt(bad, x, 256, {scheme: 'filterbank'}), /finite/);
    assert.throws(() => designTilt(sample), /finite/);
  }
  assert.throws(() => designTilt(Number.MAX_VALUE), /unrepresentable/);
});

test('tilt options require a positive integer hop or at least two valid filter levels', () => {
  const x = Float64Array.of(1, 0, -1);
  const constant = new Float64Array(x.length);
  for (const blockSamples of [1.5, 2.5, Infinity, NaN]) {
    assert.throws(() => applyTimeVaryingTilt(x, constant, 256, {blockSamples}), /blockSamples/);
  }
  for (const levels of [-1, 0, 1, 2.5, Infinity, NaN, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => applyTimeVaryingTilt(x, constant, 256, {scheme: 'filterbank', levels}), /levels/);
  }
  assert.throws(() => applyTimeVaryingTilt(x, x, 256, {scheme: 'other' as never}), /scheme/);
  assert.ok(applyTimeVaryingTilt(x, x, 256, {blockSamples: 2}).every(Number.isFinite));
  assert.ok(applyTimeVaryingTilt(x, x, 256, {scheme: 'filterbank', levels: 2}).every(Number.isFinite));
});
