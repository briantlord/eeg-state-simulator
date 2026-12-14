import assert from 'node:assert/strict';
import test from 'node:test';
import { applyReference } from '../src/analysis/referencing.ts';
import { rms } from '../src/core/generators/infraslow.ts';
import { ALL_CHANNELS, CHANNELS } from '../src/core/generators/projection.ts';
import { electrode } from '../src/mixer/artifacts/electrodes.ts';
import { FS, N } from '../src/mixer/model.ts';

const lead = ALL_CHANNELS.indexOf('Cz');
const mastoid = ALL_CHANNELS.indexOf('A1');
const defaults = {
  pop: { lead, rate: 12, uv: 150, decay: 500 },
  drift: { lead, uv: 40, hz: 0.1 },
  contact: { lead, rate: 16, uv: 40, duration: 900 },
};

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} differs from ${expected}`);
}

test('moving a raw artifact to a mastoid keeps the draw and spreads it only via reference', () => {
  for (const id of ['pop', 'contact', 'drift'] as const) {
    const p = defaults[id];
    const { signals } = electrode(id, 23, p);
    const moved = electrode(id, 23, { ...p, lead: mastoid }).signals;
    assert.equal(signals.length, ALL_CHANNELS.length);
    assert.deepEqual(moved[mastoid], signals[lead]);
    assert.ok(rms(signals[lead]!) > 0);
    for (const [i, row] of signals.entries()) if (i !== lead) assert.equal(rms(row), 0);
    for (const row of applyReference(moved, 'average').channels) assert.equal(rms(row), 0);
    const linked = applyReference(moved, 'linked-mastoid').channels;
    assert.equal(linked.length, CHANNELS.length);
    const expected = signals[lead]!.map(x => 0 - x / 2);
    for (const row of linked) assert.deepEqual(row, expected);
    const doubled = electrode(id, 23, { ...p, uv: 2 * p.uv }).signals[lead]!;
    assert.deepEqual(doubled, signals[lead]!.map(x => 2 * x));
    assert.notDeepEqual(electrode(id, 24, p).signals[lead], signals[lead]);
  }
  assert.throws(() => electrode('pop', 23, { ...defaults.pop, lead: ALL_CHANNELS.length }), RangeError);
});

test('pops and poor contact keep onsets across width edits and stop at their marked bounds', () => {
  for (const id of ['pop', 'contact'] as const) {
    const p = defaults[id];
    const max = electrode(id, 72, { ...p, duration: 3000, decay: 1500 });
    const native = electrode(id, 72, p);
    const starts = native.spans.map(s => s.start);
    assert.equal(starts.length, p.rate / 2);
    assert.deepEqual(starts, max.spans.map(s => s.start));
    for (const { spans, signals } of [native, max]) {
      const row = signals[lead]!;
      let cursor = 0;
      for (const { start, end } of spans) {
        assert.ok(start >= cursor && end <= N && start < end);
        assert.equal(rms(row.subarray(cursor, start)), 0);
        if (id === 'pop') {
          const tau = (end - start) / 3;
          near(Math.abs(row[start]!), p.uv);
          near(row[start + tau]! / row[start]!, Math.exp(-1));
          for (let i = start + 1; i < end; i++) assert.ok(Math.abs(row[i]!) < Math.abs(row[i - 1]!));
        } else {
          near(rms(row.subarray(start, end)), p.uv);
          const roughness = row.slice(start + 1, end).map((v, i) => v - row[start + i]!);
          assert.ok(rms(roughness) > p.uv / 4);
        }
        cursor = end;
      }
      assert.equal(rms(row.subarray(cursor)), 0);
    }
  }
});

test('electrode drift stays smooth and RMS-matched at partial and complete cycles', () => {
  for (const hz of [0.02, 0.1, 0.5]) {
    const { spans, signals } = electrode('drift', 0, { ...defaults.drift, hz });
    const row = signals[lead]!;
    assert.deepEqual(spans, []);
    near(rms(row), defaults.drift.uv);
    near(row.reduce((sum, x) => sum + x, 0) / N, 0);
    let crossings = 0;
    for (let i = 1; i < N; i++) {
      if (row[i]! * row[i - 1]! < 0) crossings++;
      assert.ok(Math.abs(row[i]! - row[i - 1]!) < defaults.drift.uv / 30);
    }
    assert.ok(Math.abs(crossings - 2 * hz * N / FS) <= 1);
  }
});
