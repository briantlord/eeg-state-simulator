import test from 'node:test';
import assert from 'node:assert/strict';

import { chainMagnitude, chainSections, applyFilterChain, filterInterval, filterSettlingSamples,
  FilterPass, type FilterSpec } from '../src/core/filters/hpf.ts';
import { bandEdges, scalarValue, uiDomain } from '../src/core/registry.ts';
import { SignalStream } from '../src/ui/stream.ts';
import { MAX_SEED } from '../src/core/validation.ts';

test('the high-pass control extends below the named infra-slow band', () => {
  const domain = uiDomain('filter_ui_range');
  const isf = bandEdges('isf_band');
  assert.ok(domain.lo < isf.lo, `${domain.lo} Hz does not extend below ${isf.lo} Hz`);

  const spec: FilterSpec = {
    highpassHz: domain.lo,
    lowpassHz: null,
    type: 'zeroPhase',
    order: scalarValue('filter_order'),
  };
  assert.ok(
    chainMagnitude(spec, isf.lo, scalarValue('fs')) > Math.SQRT1_2,
    'the lowest selectable high-pass should retain the lower edge of the named ISF band',
  );
});

test('the opening high-pass has high steady-state gain at the lower ISF edge', () => {
  const domain = uiDomain('filter_ui_range');
  const isf = bandEdges('isf_band');
  const opening = scalarValue('hpf_default');
  assert.equal(opening, domain.lo);
  assert.ok(chainMagnitude({
    highpassHz: opening,
    lowpassHz: scalarValue('lpf_default'),
    type: 'zeroPhase',
    order: scalarValue('filter_order'),
  }, isf.lo, scalarValue('fs')) > 0.95);
});

const fs = scalarValue('fs');
const opening: FilterSpec = {
  highpassHz: scalarValue('hpf_default'), lowpassHz: uiDomain('filter_ui_range').hi,
  type: 'zeroPhase', order: scalarValue('filter_order'),
};
const energy = (y: Float64Array) => y.reduce((sum, v) => sum + v * v, 0);

test('the guarded interior recovers steady-state gain with real context across tone phases', () => {
  const n = fs * scalarValue('display_buffer_s');
  const m = filterSettlingSamples(opening, fs);
  const f = bandEdges('isf_band').lo;
  const short = filterInterval(n, opening, fs);
  assert.equal(short.end - short.start, 0);
  assert.deepEqual(filterInterval(n + 2 * m, opening, fs), { start: m, end: m + n, margin: m });
  assert.deepEqual(filterInterval(n, opening, fs, m, m), { start: 0, end: n, margin: m });
  for (const phase of [0, Math.PI / 4, Math.PI / 2, -Math.PI / 4]) {
    const x = Float64Array.from({ length: n + 2 * m },
      (_, i) => Math.sin(2 * Math.PI * f * (i - m) / fs + phase));
    const y = applyFilterChain(x, opening, fs);
    const gain = Math.sqrt(energy(y.subarray(m, m + n)) / energy(x.subarray(m, m + n)));
    assert.ok(Math.abs(gain - chainMagnitude(opening, f, fs)) < 0.001);
  }
});

test('causal settling covers the measured step tail and needs no future samples', () => {
  for (const order of [2, 4, 8]) {
    const spec = { ...opening, order, type: 'causal' } as const;
    const m = filterSettlingSamples(spec, fs);
    const x = new Float64Array(2 * m + 1).fill(1, 1);
    const y = applyFilterChain(x, spec, fs);
    assert.ok(y.subarray(m + 1).every(v => Math.abs(v) < 0.001));
    assert.deepEqual(filterInterval(x.length, spec, fs), { start: m, end: x.length, margin: m });
    const pass = new FilterPass(chainSections(spec, fs));
    for (const [from, to] of [[0, 1], [1, 915], [915, m], [m, x.length]] as const) {
      assert.deepEqual(pass.push(x.subarray(from, to)), y.subarray(from, to));
    }
  }
  const off = { ...opening, highpassHz: null, lowpassHz: null };
  assert.deepEqual(filterInterval(10, off, fs), { start: 0, end: 10, margin: 0 });
});

test('zero-phase join uses one uninterrupted pass through the actual prefetched block', () => {
  const stream = new SignalStream({ seed: 20260728, state: 'n3' });
  const first = stream.channels;
  const n = first[0]!.length;
  stream.filtered(opening);
  stream.advance(stream.segmentSeconds);
  const middle = stream.channels;
  const pair = stream.filtered(opening);
  assert.ok(pair.previous);
  assert.equal(pair.interval.end - pair.interval.start, 0);
  stream.advance(stream.segmentSeconds);
  const raw = new Float64Array(3 * n);
  for (const [c, current] of pair.current.entries()) {
    raw.set(first[c]!);
    raw.set(middle[c]!, n);
    raw.set(stream.channels[c]!, 2 * n);
    const full = applyFilterChain(raw, opening, fs);
    assert.deepEqual(pair.previous[c], full.subarray(0, n));
    assert.deepEqual(current, full.subarray(n, 2 * n));
  }
});

test('causal history survives skipped rolls, resets on configuration change and accepts max seed', () => {
  const stream = new SignalStream({ seed: MAX_SEED, state: 'wake_ec' });
  const spec = { ...opening, type: 'causal' } as const;
  const first = stream.channels[0]!;
  const n = first.length;
  stream.filtered(spec);
  stream.advance(stream.segmentSeconds * 2);
  const pair = stream.filtered(spec);
  const raw = new Float64Array(3 * n);
  raw.set(first);
  raw.set(stream.previous!.channels[0]!, n);
  raw.set(stream.channels[0]!, 2 * n);
  const full = applyFilterChain(raw, spec, fs);
  assert.deepEqual(pair.previous![0], full.subarray(n, 2 * n));
  assert.deepEqual(pair.current[0], full.subarray(2 * n));
  const updated = { ...spec, highpassHz: 0.5 };
  assert.deepEqual(stream.filtered(updated).current[0],
    applyFilterChain(raw.subarray(n), updated, fs).subarray(n));
  assert.throws(() => stream.reset({ seed: MAX_SEED + 1 }), /Seed/);
  assert.equal(stream.segmentIndex, 2);
  stream.reset();
  assert.equal(stream.filtered(spec).previous, null);
  assert.deepEqual(stream.filtered(spec).current[0], full.subarray(0, n));
});

test('the lowest selectable high-pass remains numerically stable on a live buffer', () => {
  const fs = scalarValue('fs');
  const n = fs * scalarValue('display_buffer_s');
  const x = new Float64Array(n);
  const frequency = bandEdges('isf_band').lo;
  for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * frequency * i) / fs);

  const y = applyFilterChain(x, {
    highpassHz: uiDomain('filter_ui_range').lo,
    lowpassHz: null,
    type: 'zeroPhase',
    order: scalarValue('filter_order'),
  }, fs);
  assert.ok(y.every(Number.isFinite));
});

test('comparison replays one causal history after a late cutoff edit and a cached cutoff reversal', () => {
  // These two N2 options have identical waveforms. Every observed sample must
  // therefore agree, even when one model skipped earlier filter changes.
  const common = { seed: 20260728, state: 'n2' } as const;
  const a = new SignalStream({ ...common, spectralModel: 'adaptive-v7' });
  const b = new SignalStream({ ...common, spectralModel: 'individual-v8' });
  const spec = { ...opening, highpassHz: 0.02, type: 'causal' } as const;
  const n = a.channels[0]!.length;
  const compare = (expectedOrigin: number) => {
    const first = a.filtered(spec);
    assert.equal(first.filterStart, expectedOrigin * n);
    b.matchPlayhead(a, spec);
    assert.equal(b.elapsedS, a.elapsedS);
    const other = b.filtered(spec);
    assert.equal(other.filterStart, first.filterStart);
    assert.deepEqual(other.interval, first.interval);
    assert.deepEqual(other.current, first.current);
    assert.deepEqual(other.previous, first.previous);
    a.matchPlayhead(b, spec);
    assert.equal(a.filtered(spec), first, 'return to the cached original view');
  };
  a.filtered(opening);
  a.advance(285);
  compare(2);
  a.advance(a.segmentSeconds + 0.123);
  compare(2);
  a.filtered(opening);
  // B retained the same numerical cutoff, but from an earlier origin.
  compare(3);
  a.seekTo(0);
  compare(3);
  const reverse = a.filtered({ ...spec, type: 'zeroPhase' });
  b.matchPlayhead(a, { ...spec, type: 'zeroPhase' });
  assert.deepEqual(b.filtered({ ...spec, type: 'zeroPhase' }), reverse);
});
