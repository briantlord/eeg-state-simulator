import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeState } from '../src/core/generators/compose.ts';
import { Rng } from '../src/core/rng/xoshiro128pp.ts';
import { MAX_RECORD_SAMPLES, MAX_SEED, assertSeed, assertSignalDimensions } from '../src/core/validation.ts';

test('accept uint32 boundaries and reject seed aliases before synthesis', () => {
  for (const seed of [0, MAX_SEED]) assert.doesNotThrow(() => assertSeed(seed));
  for (const seed of [-1, 0.4, MAX_SEED + 1, NaN, Infinity]) {
    assert.throws(() => composeState(seed, 'n2', 256), /unsigned 32-bit/);
    assert.throws(() => Rng.fromSeed(seed), /unsigned 32-bit/);
    assert.throws(() => Rng.substream(seed, 'test'), /unsigned 32-bit/);
  }
});

test('unsafe record sizes, sample rates and derived power ratios fail before allocation', () => {
  assert.doesNotThrow(() => assertSignalDimensions(MAX_RECORD_SAMPLES, 256, -200));
  for (const n of [0, -1, Infinity, NaN, 1.1, MAX_RECORD_SAMPLES + 1]) {
    assert.throws(() => composeState(0, 'n2', n), /Sample count/);
  }
  for (const fs of [0, NaN, 90, Infinity]) {
    assert.throws(() => composeState(0, 'n2', 256, fs), /Sampling rate/);
  }
  for (const snrDb of [NaN, Infinity, -7000, 7000, 4000]) {
    assert.throws(() => composeState(0, 'n2', 256, 256, { snrDb }), /gain/);
  }
});

test('exact source muting stays available only for programmatic research ablations', () => {
  assert.throws(() => assertSignalDimensions(7680, 256, -Infinity), /gain/);
  const muted = composeState(7, 'n2', 7680, 256, { snrDb: -Infinity });
  const suppressed = composeState(7, 'n2', 7680, 256, { snrDb: -Infinity, suppressGraphoelements: true });
  assert.equal(muted.truth.graphoelementGain, 0);
  assert.ok(muted.channels.every(row => row.every(Number.isFinite)));
  assert.deepEqual(muted.channels, suppressed.channels);
});

test('invalid onset rates cannot stall the scheduler', () => {
  for (const slowOscRatePerMin of [-1, NaN, Infinity, 1e30]) {
    assert.throws(() => composeState(7, 'n3', 7680, 256, { slowOscRatePerMin }), /oscillation rate/);
  }
});
