import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { edf } from '../src/interchange/edf.ts';
import type { Recording } from '../src/interchange/types.ts';
import { FS, N, preset } from '../src/mixer/model.ts';

const decoder = new TextDecoder();
const text = (data: Uint8Array, start: number, n: number) => decoder.decode(data.subarray(start, start + n));
const field = (data: Uint8Array, start: number, n: number) => text(data, start, n).trim();

function fixture(): Recording {
  const signals = CHANNELS.map((_, c) => Float64Array.from({ length: N },
    (_, i) => Math.sin(i * 0.13 + c) * c * c / 3));
  signals[2]![N - 1] = -100.00001;
  signals[3]![FS] = 9876.54321;
  signals[4]!.fill(0.00002);
  return { name: 'Private label', recipe: preset('wake_ec', 1, 'contralateral'), signals, events: [] };
}

test('EDF+C fixed-width header, channel order, synthetic identity and bounded µV quantization', () => {
  const data = fixture();
  const bytes = edf(data);
  const header = +field(bytes, 184, 8);
  const count = +field(bytes, 252, 4);
  assert.equal(header, 256 * (1 + count));
  assert.equal(count, CHANNELS.length + 1);
  assert.match(text(bytes, 0, header), /^[\x20-\x7e]+$/);
  assert.equal(field(bytes, 0, 8), '0');
  assert.equal(field(bytes, 8, 80), 'X X X X');
  assert.match(field(bytes, 88, 80), /^Startdate 01-JAN-2000 X X EEG-Simulator Synthetic contralateral$/);
  assert.equal(text(bytes, 168, 16), '01.01.0000.00.00');
  assert.equal(field(bytes, 192, 44), 'EDF+C');
  assert.equal(+field(bytes, 236, 8), N / FS);
  assert.equal(+field(bytes, 244, 8), 1);
  const get = (c: number, offset: number, width = 8) => field(bytes, 256 + offset * count + c * width, width);
  const tal = count - 1;
  assert.equal(get(tal, 0, 16), 'EDF Annotations');
  assert.equal(get(tal, 96), '');
  assert.equal(get(tal, 120), '-32768');
  assert.equal(get(tal, 128), '32767');
  const recordBytes = 2 * (FS * tal + Number(get(tal, 216)));
  assert.equal(bytes.length, header + recordBytes * N / FS);
  const view = new DataView(bytes.buffer);
  for (const [c, ch] of CHANNELS.entries()) {
    assert.equal(get(c, 0, 16), 'EEG ' + ch + (ch.endsWith('z') ? '-Ref' : /[13579]$/.test(ch) ? '-A2' : '-A1'));
    assert.equal(get(c, 96), 'uV');
    assert.equal(+get(c, 216), FS);
    const lo = +get(c, 104), hi = +get(c, 112);
    const dmin = +get(c, 120), dmax = +get(c, 128);
    assert.equal(dmax, 32767);
    assert.equal(dmin, -32767);
    const lead = data.signals[c]!;
    assert.ok(lo < hi && lo <= Math.min(...lead) && hi >= Math.max(...lead));
    const step = (hi - lo) / (dmax - dmin);
    for (const [i, value] of lead.entries()) {
      const offset = header + Math.floor(i / FS) * recordBytes + 2 * (c * FS + i % FS);
      const digital = view.getInt16(offset, true);
      const decoded = lo + step * (digital - dmin);
      assert.ok(Math.abs(value - decoded) <= step / 2 + 1e-10);
      if (value === 0) assert.equal(digital, 0);
    }
  }
});

test('EDF+ TALs retain UTF-8, last-sample points, precise durations and per-record clocks', () => {
  const data = fixture();
  data.recipe.reference = 'laplacian';
  const marker = { kind: 'marker', track: '' };
  data.events = [
    { ...marker, start: 0, end: 0, label: '始まり 🧠' },
    { ...marker, start: FS - 1, end: 2 * FS, label: '跨' },
    { ...marker, start: FS, end: FS + 1, label: 'θ' },
    { ...marker, start: N - 1, end: N - 1, label: 'End' },
  ];
  const bytes = edf(data);
  assert.equal(field(bytes, 256, 16), 'EEG Fp1-Ref1');
  const header = +field(bytes, 184, 8);
  const record = (bytes.length - header) / (N / FS);
  const size = record - CHANNELS.length * FS * 2;
  assert.equal(size % 2, 0);
  const expected = new Map([
    [0, '+0\x14始まり 🧠\x14\0+0.99609375\x151.00390625\x14跨\x14\0'],
    [1, '+1\x150.00390625\x14θ\x14\0'],
    [29, '+29.99609375\x14End\x14\0'],
  ]);
  for (let s = 0; s < N / FS; s++) {
    const tals = text(bytes, header + (s + 1) * record - size, size);
    const body = '+' + s + '\x14\x14\0' + (expected.get(s) ?? '');
    assert.equal(tals, body.padEnd(tals.length, '\0'));
  }
});

test('EDF+ rejects mismatched recordings, float overflow and malformed TALs without silent clipping', () => {
  const data = fixture();
  assert.throws(() => edf({ ...data, signals: data.signals.slice(1) }), /complete/);
  const lead = data.signals[0]!;
  lead[0] = NaN;
  assert.throws(() => edf(data), /Non-finite/);
  lead[0] = 1e9;
  assert.throws(() => edf(data), /range/);
  lead[0] = 0;
  const marker = { kind: 'marker', track: '', start: 0, end: 0, label: 'a' };
  for (const invalid of [{ start: -1 }, { end: N + 1 }, { start: 0.5 }, { label: 'a\x14b' }, { label: '\ud800' }]) {
    assert.throws(() => edf({ ...data, events: [{ ...marker, ...invalid }] }), /annotation/);
  }
  assert.throws(() => edf({ ...data, events: [{ ...marker, label: 'x'.repeat(61440) }] }), /Too many/);
});
