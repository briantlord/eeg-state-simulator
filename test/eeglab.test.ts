import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { eeglab } from '../src/interchange/eeglab.ts';
import type { Recording } from '../src/interchange/types.ts';
import { FS, preset } from '../src/mixer/model.ts';

function fixture(): Recording {
  return {
    name: 'α challenge', recipe: preset('wake_ec', 1, 'average'),
    signals: CHANNELS.map((_, c) => Float64Array.of(c + Math.PI, -c, 0, 1 / (c + 1))),
    events: [
      { start: 0, end: 0, label: 'α 茶', kind: 'marker', track: '' },
      { start: 1, end: 4, label: 'Blink', kind: 'artifact', track: 'blink' },
    ],
  };
}

// Walk tagged elements without assuming MATLAB field offsets or ordering.
function elements(bytes: Buffer) {
  const out: Buffer[] = [];
  for (let pos = 0; pos < bytes.length;) {
    const small = bytes.readUInt16LE(pos + 2);
    const size = small || bytes.readUInt32LE(pos + 4);
    const begin = pos + (small ? 4 : 8);
    assert.ok(begin + size <= bytes.length);
    out.push(bytes.subarray(begin, begin + size));
    pos += small ? 8 : 8 + Math.ceil(size / 8) * 8;
  }
  return out;
}

function struct(bytes: Buffer, i = 0) {
  const fields = elements(bytes);
  assert.equal(fields[0]!.readUInt32LE(), 2);
  const names = fields[4]!.toString().split(/\0+/).filter(Boolean);
  const offset = 5 + i * names.length;
  return (name: string) => {
    const j = names.indexOf(name);
    assert.ok(j >= 0, 'missing ' + name);
    return fields[offset + j]!;
  };
}

function payload(matrix: Buffer) { return elements(matrix)[3]!; }

test('EEGLAB stores the exact continuous mix in MATLAB column order with the correct sample clock', () => {
  const recording = fixture();
  const file = Buffer.from(eeglab(recording));
  assert.deepEqual(file.subarray(124, 128), Buffer.from([0, 1, 73, 77]));
  assert.equal(file.readUInt32LE(128), 14);
  assert.equal(file.readUInt32LE(132), file.length - 136);
  const top = file.subarray(136);
  assert.equal(elements(top)[2]!.toString(), 'EEG');
  const eeg = struct(top);
  assert.equal(payload(eeg('setname')).toString(), recording.name);
  assert.equal(payload(eeg('srate')).readDoubleLE(), FS);
  assert.equal(payload(eeg('xmax')).readDoubleLE(), 3 / FS);
  assert.equal(payload(eeg('times')).readDoubleLE(24), 3000 / FS);
  const [flags, shape, , data] = elements(eeg('data'));
  assert.equal(flags!.readUInt32LE(), 6);
  assert.equal(shape!.readUInt32LE(), CHANNELS.length);
  assert.equal(shape!.readUInt32LE(4), 4);
  recording.signals.forEach((values, c) => {
    assert.equal(payload(struct(eeg('chanlocs'), c)('labels')).toString(), CHANNELS[c]);
    values.forEach((value, i) => assert.equal(data!.readDoubleLE(8 * (i * CHANNELS.length + c)), value));
  });
  recording.events.forEach((event, i) => {
    const e = struct(eeg('event'), i);
    assert.equal(payload(e('type')).toString(), event.label);
    assert.equal(payload(e('latency')).readDoubleLE(), event.start + 1);
    assert.equal(payload(e('duration')).readDoubleLE(), event.end - event.start);
    assert.equal(payload(e('urevent')).readDoubleLE(), i + 1);
  });
});

test('EEGLAB char dimensions agree in MATLAB and SciPy, including escaped non-BMP labels', () => {
  const r = fixture();
  r.events[0]!.label = '🌙 or \\u{1F319}';
  const eeg = struct(Buffer.from(eeglab(r)).subarray(136));
  const label = struct(eeg('event'))('type');
  const text = payload(label).toString();
  assert.equal(text, '\\u{1F319} or \\u{5C}u{1F319}');
  assert.equal(elements(label)[1]!.readUInt32LE(4), Array.from(text).length);
  assert.equal(text.replace(/\\u\{([0-9A-F]+)\}/g, (_, code) =>
    String.fromCodePoint(parseInt(code, 16))), r.events[0]!.label);
});

test('EEGLAB permits zero events and rejects data loss or invalid sample positions', () => {
  const r = fixture();
  r.events = [];
  const eeg = struct(Buffer.from(eeglab(r)).subarray(136));
  assert.equal(payload(eeg('event')).length, 0);
  assert.equal(payload(eeg('urevent')).length, 0);
  assert.throws(() => eeglab({ ...r, signals: r.signals.slice(1) }), /scalp channel/);
  assert.throws(() => eeglab({ ...r, events: [{ ...fixture().events[1]!, end: 5 }] }), /outside/);
  r.signals[0]![0] = NaN;
  assert.throws(() => eeglab(r), /numeric/);
});
