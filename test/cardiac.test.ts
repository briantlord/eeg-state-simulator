import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createCardiacState,
  synthesizeEcg,
  synthesizeEcgChunk,
  type CardiacState,
} from '../src/core/generators/cardiac.ts';
import {
  createRespiratoryState,
  synthesizeRespiration,
  synthesizeRespirationChunk,
} from '../src/core/generators/respiration.ts';
import { SignalStream } from '../src/ui/stream.ts';
import { scalarValue, STATES, type StateId } from '../src/core/registry.ts';
import { Rng } from '../src/core/rng/xoshiro128pp.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { fitPhaseHarmonic } from '../src/core/dsp/phaseHarmonic.ts';

const FS = scalarValue('fs');

function concatenate(a: Float64Array, b: Float64Array): Float64Array {
  const out = new Float64Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

test('whole-record and chunked cardiac synthesis are sample-identical', () => {
  const seed = 7712;
  const split = FS * 73;
  const tail = FS * 107;
  const respiration = synthesizeRespiration(seed, split + tail, 'n3', FS);
  const whole = synthesizeEcg(seed, 'n3', respiration, FS);

  const firstResp = synthesizeRespirationChunk(
    createRespiratoryState(seed, 'n3', FS),
    split,
  );
  const secondResp = synthesizeRespirationChunk(firstResp.state, tail);
  const first = synthesizeEcgChunk(
    createCardiacState(seed, 'n3', FS),
    firstResp.result,
  );
  const second = synthesizeEcgChunk(first.state, secondResp.result);

  assert.deepEqual(concatenate(first.result.ecg, second.result.ecg), whole.ecg);
  assert.deepEqual(
    [...first.result.rPeaks, ...second.result.rPeaks.map((peak) => peak + split / FS)],
    whole.rPeaks,
  );
});

test('a cardiac checkpoint survives JSON serialization exactly', () => {
  const seed = 887;
  const firstResp = synthesizeRespirationChunk(
    createRespiratoryState(seed, 'rem', FS),
    FS * 19,
  );
  const secondResp = synthesizeRespirationChunk(firstResp.state, FS * 23);
  const first = synthesizeEcgChunk(
    createCardiacState(seed, 'rem', FS),
    firstResp.result,
  );
  const restored = JSON.parse(JSON.stringify(first.state)) as CardiacState;
  const memory = synthesizeEcgChunk(first.state, secondResp.result);
  const json = synthesizeEcgChunk(restored, secondResp.result);

  assert.deepEqual(json.result.ecg, memory.result.ecg);
  assert.deepEqual(json.result.rPeaks, memory.result.rPeaks);
  assert.deepEqual(json.state, memory.state);
});

function compareChunks(seed: number, state: StateId, lengths: number[]) {
  const n = lengths.reduce((sum, len) => sum + len, 0);
  const initial = createCardiacState(seed, state, FS);
  const whole = synthesizeEcgChunk(initial, synthesizeRespiration(seed, n, state, FS));
  let respiratory = createRespiratoryState(seed, state, FS);
  let cardiac = initial;
  const ecg = new Float64Array(n);
  const peaks: number[] = [], intervals: number[] = [];
  for (const length of lengths) {
    const resp = synthesizeRespirationChunk(respiratory, length);
    const { result, state: next } = synthesizeEcgChunk(cardiac, resp.result);
    ecg.set(result.ecg, cardiac.absoluteSample);
    for (const peak of result.rPeaks) peaks.push(peak + cardiac.absoluteSample / FS);
    intervals.push(...result.rrIntervalsS);
    respiratory = JSON.parse(JSON.stringify(resp.state));
    cardiac = JSON.parse(JSON.stringify(next));
  }
  assert.deepEqual(intervals, whole.result.rrIntervalsS);
  assert.deepEqual(peaks, whole.result.rPeaks);
  assert.deepEqual(ecg, whole.result.ecg);
  assert.deepEqual(cardiac, whole.state);
  return whole.result;
}

test('fractional R peaks at a 90 s boundary use the same respiratory sample in both runs', () => {
  const split = 90 * FS;
  const result = compareChunks(339, 'n2', [split, split]);
  assert.ok(result.rPeaks.some(peak => peak * FS > split - 0.5 && peak * FS < split));
});

test('ECG, peaks, RR and state survive randomized chunk sizes and JSON checkpoints in every state', () => {
  for (const state of STATES) {
    const sizes = Rng.substream(339, `cardiac/chunk-test/${state}`);
    const lengths = Array.from({ length: 128 }, (_, i) =>
      i % 5 === 0 ? 1 : Math.floor(sizes.uniform(1, FS * 3)));
    compareChunks(339, state, lengths);
  }
});

test('RSA truth uses the respiratory sample held at each fractional R peak', () => {
  const result = composeState(339, 'n2', 30 * FS, FS);
  const cardiac = result.truth.cardiac;
  const phases = cardiac.rPeaksS.map(t => result.respirationPhase[Math.floor(t * FS)]!);
  const fit = fitPhaseHarmonic(cardiac.rrIntervalsS, phases);
  assert.ok(fit);
  assert.equal(cardiac.recoveredRsaAmplitudeMs, fit.amplitude * 1000);
  assert.equal(cardiac.recoveredRsaR2, fit.r2);
});

test('one seed carries the same cardiac phenotype through every state', () => {
  const wake = createCardiacState(221, 'wake_ec', FS);
  for (const state of ['n1', 'n2', 'n3', 'rem'] as const) {
    assert.equal(createCardiacState(221, state, FS).subjectHrMultiplier, wake.subjectHrMultiplier);
  }
});

test('RSA is stronger in NREM than REM and weakest in wake', () => {
  const wake = createCardiacState(1, 'wake_ec', FS).rsaAmplitudeS;
  const n2 = createCardiacState(1, 'n2', FS).rsaAmplitudeS;
  const n3 = createCardiacState(1, 'n3', FS).rsaAmplitudeS;
  const rem = createCardiacState(1, 'rem', FS).rsaAmplitudeS;
  assert.ok(wake < rem);
  assert.ok(rem < n2);
  assert.ok(n2 < n3);
});

test('the live buffer preserves ECG morphology and beat timing across its join', () => {
  const seed = 9903;
  const stream = new SignalStream({ seed, state: 'n2' });
  const n = stream.ecg.length;
  stream.advance(stream.segmentSeconds * 0.8);
  stream.advance(stream.segmentSeconds * 0.2 + 0.01);
  assert.ok(stream.previous);

  const live = concatenate(stream.previous.ecg, stream.ecg);
  const respiration = synthesizeRespiration(seed, n * 2, 'n2', FS);
  const whole = synthesizeEcg(seed, 'n2', respiration, FS);
  assert.deepEqual(live, whole.ecg);
  assert.deepEqual(
    [...stream.previous.rPeaks, ...stream.rPeaks.map((peak) => peak + n / FS)],
    whole.rPeaks,
  );
});
