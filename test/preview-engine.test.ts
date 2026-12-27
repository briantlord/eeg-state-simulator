import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scalarValue } from '../src/core/registry.ts';
import { PreviewEngine, type PreviewFrame, type PreviewRequest } from '../src/ui/preview-engine.ts';
import { SignalStream } from '../src/ui/stream.ts';

const seconds = scalarValue('display_buffer_s');
const n = seconds * scalarValue('fs');
const causal = { highpassHz: 0.02, lowpassHz: 35, order: 4, type: 'causal' } as const;
const zero = { ...causal, type: 'zeroPhase' } as const;
const request: PreviewRequest = {
  seed: 20260728, state: 'n2', compose: { spectralModel: 'adaptive-v7' },
  segmentIndex: 0, filterOrigin: 0, spec: causal,
};

// Compare with the ordinary synchronous APIs. Never call alignStep or warm on the oracle.
function compare(frame: PreviewFrame, stream: SignalStream, req: PreviewRequest) {
  assert.equal(stream.segmentIndex, req.segmentIndex);
  assert.equal(frame.filtered.filterStart, req.filterOrigin * n);
  assert.deepEqual(frame.current, stream.segment);
  assert.deepEqual(frame.previous, stream.previous);
  assert.deepEqual(frame.filtered, stream.filtered(req.spec));
}

test('preview reuses equivalent sleep and wake recipes while truth follows the chosen model', () => {
  const engine = new PreviewEngine();
  for (const state of ['n1', 'n2', 'rem', 'wake_ec', 'wake_eo'] as const) {
    const first = engine.prepare({ ...request, state });
    for (const spectralModel of ['hmc-v3', 'hmc-v4', 'regional-v5', 'traveling-v6', 'individual-v8'] as const) {
      const next = engine.prepare({ ...request, state, compose: { spectralModel } });
      assert.equal(next.current.channels, first.current.channels);
      assert.equal(next.filtered, first.filtered);
      assert.equal(next.current.truth.spectralModel, state.startsWith('wake') ? undefined : spectralModel);
      assert.deepEqual(next.stats, first.stats);
    }
    assert.equal(first.current.truth.spectralModel, state.startsWith('wake') ? undefined : 'adaptive-v7');
  }
  assert.equal(engine.stats.generations, 5);
});

test('a warm join is exact and does not advance the playhead or detach retained arrays', () => {
  for (const spec of [causal, zero]) {
    const engine = new PreviewEngine();
    const req = { ...request, spec };
    const oracle = new SignalStream({ seed: req.seed, state: req.state, ...req.compose });
    const initial = engine.prepare(req);
    compare(initial, oracle, req);
    // The browser can change its structured clone without mutating the worker's state.
    structuredClone(initial).current.channels[0]!.fill(0);
    engine.warm(req);
    engine.warm(req);
    const warmed = engine.stats.generations;
    assert.equal(warmed, initial.stats.generations + 1);
    compare(engine.prepare(req), oracle, req);
    oracle.advance(seconds);
    const rolled = { ...req, segmentIndex: 1 };
    compare(engine.prepare(rolled), oracle, rolled);
    assert.equal(engine.stats.generations, warmed);
    engine.warm(req);
    assert.equal(engine.stats.generations, warmed, 'stale warm request ignored');
  }
});

test('controller-only replay recovers the exact joined input and supports late changes and cancellation', () => {
  const req = { ...request, state: 'n3' as const, compose: {spectralModel:'individual-v8' as const, participantSeed:0},
    spec: zero, segmentIndex: 6, filterOrigin: 4 };
  const oracle = new SignalStream({seed: req.seed, state:req.state, ...req.compose});
  oracle.advance(seconds * 5);
  oracle.filtered(req.spec);
  oracle.advance(seconds);
  const engine = new PreviewEngine();
  let frame: PreviewFrame | undefined;
  do {
    const before = engine.stats.generations;
    frame = engine.prepareStep(req);
    assert.ok(engine.stats.generations - before <= 1);
  } while (!frame);
  compare(frame, oracle, req);
  assert.ok(frame.stats.generations < 8);
  const changed = { ...req, filterOrigin: 5, spec: causal };
  compare(engine.prepare(changed), oracle, changed);
  compare(engine.prepare({...changed, spec: zero}), oracle, {...changed, spec: zero});

  // Interrupt just after synthesizing a bridge whose own leading edge was skipped.
  const far = { ...req, segmentIndex: 12, filterOrigin: 11 };
  assert.equal(engine.prepareStep(far), undefined);
  oracle.reset();
  const reset = { ...req, segmentIndex: 0, filterOrigin: 0 };
  compare(engine.prepare(reset), oracle, reset);
});

test('LRU evicts by both stream count and backing-store bytes, retaining recently read entries', () => {
  const engine = new PreviewEngine();
  const at = (seed: number) => ({...request, seed});
  for (const seed of [1,2,3,4,1,5]) engine.prepare(at(seed));
  assert.equal(engine.stats.streams, 4);
  assert.equal(engine.stats.generations, 5);
  engine.prepare(at(1));
  assert.equal(engine.stats.generations, 5);
  engine.prepare(at(2));
  assert.equal(engine.stats.generations, 6);
  // 21 EEG channels and 3 auxiliary signals. A causal view aliases its forward pass.
  assert.equal(engine.stats.retainedBytes, 4 * (24 + 21) * n * 8);
  for (const seed of [5,1,2,3]) {
    const req = {...at(seed), spec: zero, segmentIndex: 1};
    engine.prepare(req);
    engine.warm(req);
    assert.ok(engine.stats.retainedBytes <= 96 * 1024 * 1024);
  }
  // Four raw segments, two forward outputs and two independent backward outputs.
  assert.equal(engine.stats.streams, 3);
  assert.equal(engine.stats.retainedBytes, 3 * (4 * 24 + 4 * 21) * n * 8);
});

test('malformed replay requests fail before a worker starts synthesizing', () => {
  const engine = new PreviewEngine();
  for (const [segmentIndex, filterOrigin] of [[-1,0], [NaN,0], [0,1], [3,3], [2,-1], [2,0.5]] as const) {
    assert.throws(() => engine.prepare({...request, segmentIndex, filterOrigin}), /segment/);
  }
  assert.equal(engine.stats.generations, 0);
});
