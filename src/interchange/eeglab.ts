/** @lit-ok-file MATLAB Level 5 format tags, byte offsets, unit conversions
 * and EEGLAB polar coordinates. No generator parameters.
 * https://www.mathworks.com/help/pdf_doc/matlab/matfile_format.pdf
 * https://eeglab.org/tutorials/ConceptsGuide/Data_Structures.html */
import { CHANNEL_POSITIONS } from '../core/generators/projection.ts';
import { FS } from '../mixer/model.ts';
import type { Recording } from './types.ts';

const mi = { int8: 1, int32: 5, uint32: 6, double: 9, matrix: 14, utf8: 16 };
const mx = { struct: 2, char: 4, double: 6 };
const utf8 = new TextEncoder();
type Field = string | number | Uint8Array;

function words(...values: number[]) {
  const bytes = new Uint8Array(4 * values.length);
  const view = new DataView(bytes.buffer);
  values.forEach((v, i) => view.setUint32(i * 4, v, true));
  return bytes;
}

/** The tag excludes trailing padding. Nested matrix elements are themselves
 * aligned so they can be copied directly into the containing struct. */
function element(type: number, ...parts: Uint8Array[]) {
  const length = parts.reduce((sum, p) => sum + p.length, 0);
  const result = new Uint8Array(8 + Math.ceil(length / 8) * 8);
  result.set(words(type, length));
  let offset = 8;
  for (const p of parts) {
    result.set(p, offset);
    offset += p.length;
  }
  return result;
}

function matrix(kind: number, rows: number, cols: number, name: string, ...body: Uint8Array[]) {
  return element(mi.matrix, element(mi.uint32, words(kind, 0)),
    element(mi.int32, words(rows, cols)), element(mi.int8, utf8.encode(name)), ...body);
}

function doubles(rows: number, cols: number, at: (row: number, col: number) => number) {
  const bytes = new Uint8Array(rows * cols * 8);
  const view = new DataView(bytes.buffer);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const value = at(r, c);
      if (!Number.isFinite(value)) throw new Error('Invalid EEGLAB numeric value.');
      view.setFloat64((c * rows + r) * 8, value, true);
    }
  }
  return matrix(mx.double, rows, cols, '', element(mi.double, bytes));
}

const empty = doubles(0, 0, () => 0);

function field(value: Field) {
  if (typeof value === 'number') return doubles(1, 1, () => value);
  if (typeof value === 'string') {
    // MATLAB's MAT reader counts UTF-16 units, SciPy counts code points.
    // With a supplementary character either width makes one reader reject
    // the entire file. Escape those characters and literal escape prefixes,
    // reversibly. The package's events.json retains the original strings.
    const text = value.replace(/\\(?=u\{)|[\uD800-\uDFFF\u{10000}-\u{10FFFF}]/gu,
      ch => '\\u{' + ch.codePointAt(0)!.toString(16).toUpperCase() + '}');
    return matrix(mx.char, text ? 1 : 0, text.length, '', element(mi.utf8, utf8.encode(text)));
  }
  return value;
}

function structs(rows: Record<string, Field>[], name = '') {
  if (!rows.length) return empty;
  const keys = Object.keys(rows[0]!);
  // Null-terminated, fixed-width ASCII field names. The length itself is a
  // four-byte integer in the MAT small data element format.
  const width = Math.max(...keys.map(key => key.length)) + 1;
  const names = new Uint8Array(width * keys.length);
  keys.forEach((key, i) => names.set(utf8.encode(key), i * width));
  return matrix(mx.struct, 1, rows.length, name, words(mi.int32 | (4 << 16), width),
    element(mi.int8, names), ...rows.flatMap(row => keys.map(key => field(row[key]!))));
}

/** Continuous one-file .set. The top-level EEG struct carries the complete
 * referenced mix in µV, with no float32 conversion or external .fdt. */
export function eeglab({ name, signals, recipe, events }: Recording): Uint8Array<ArrayBuffer> {
  const n = signals[0]?.length;
  if (!n || signals.length !== CHANNEL_POSITIONS.length || signals.some(s => s.length !== n)) {
    throw new Error('EEGLAB needs one equally sized trace per scalp channel.');
  }
  const urevents = events.map(({ start, end, label, kind, track }) => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
        end < start || start >= n || end > n) throw new Error('EEGLAB event outside recording.');
    return { type: label, latency: start + 1, duration: end - start, kind, track };
  });
  // EEGLAB places the nose at 0° and the rim at radius 0.5. The source
  // montage is a rounded 2-D projection, so we omit measured XYZ coordinates.
  const chanlocs = structs(CHANNEL_POSITIONS.map(({ label, x, y }) => ({
    labels: label, type: 'EEG', theta: Math.atan2(x, y) * 180 / Math.PI,
    radius: Math.min(1, Math.hypot(x, y)) / 2,
  })));
  const reference = recipe.reference;
  const eeg = structs([{
    setname: name, filename: '', filepath: '', subject: '', group: '', condition: recipe.state,
    session: empty, comments: 'EEG Simulator synthetic recording in uV. Reference: ' + reference,
    nbchan: signals.length, trials: 1, pnts: n, srate: FS, xmin: 0, xmax: (n - 1) / FS,
    times: doubles(1, n, (_, sample) => sample * 1000 / FS),
    data: doubles(signals.length, n, (lead, sample) => signals[lead]![sample]!),
    icaact: empty, icawinv: empty, icasphere: empty, icaweights: empty, icachansind: empty,
    chanlocs, urchanlocs: chanlocs,
    ref: reference === 'average' ? 'average' : reference === 'linked-mastoid' ? 'common' : 'unknown',
    event: structs(urevents.map((e, i) => ({ ...e, urevent: i + 1 }))), urevent: structs(urevents),
    epoch: empty, history: '', saved: 'yes', datfile: '', etc: structs([{ reference, units: 'uV' }]),
  }], 'EEG');
  const file = new Uint8Array(128 + eeg.length);
  file.set(utf8.encode('MATLAB 5.0 MAT-file, EEG Simulator synthetic recording'.padEnd(116)));
  file.set([0, 1, 0x49, 0x4d], 124); // version 0x0100, little-endian IM
  file.set(eeg, 128);
  return file;
}
