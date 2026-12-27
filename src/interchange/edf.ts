/** @lit-ok-file EDF+ record layout, ASCII field widths and signed integer encoding.
 * https://www.edfplus.info/specs/edf.html and edfplus.html §§2.1–2.2. */
import { CHANNELS } from '../core/generators/projection.ts';
import { DURATIONS, FS, durationOf, type Recipe } from '../mixer/model.ts';
import type { Annotation, Recording } from './types.ts';

const encoder = new TextEncoder();
const MAX_CODE = 32767;
const MAX_RECORD_BYTES = 61440;

/** Symmetric limits keep zero exact. Round outwards before encoding so the
 * quantizer uses precisely the scale the reader sees in both 8-byte fields. */
function physicalLimit(lead: Float64Array) {
  let peak = 0;
  for (const x of lead) {
    if (!Number.isFinite(x)) throw new Error('Non-finite EEG sample in EDF+ export.');
    peak = Math.max(peak, Math.abs(x));
  }
  if (!peak) return 1;
  for (let scale = 100000; scale >= 1; scale /= 10) {
    const limit = Math.ceil(peak * scale) / scale;
    if (limit >= peak && String(-limit).length <= 8 && limit < 10000000) return limit;
  }
  throw new Error('EEG amplitude exceeds the EDF+ header range.');
}

// Standard derivation labels (edftexts.html §2.4). The full linked-mastoid
// expression exceeds the field width for Fp1/Fp2. Reference mode is in the
// recording ID, with distinct local references for the spatial Laplacian.
function derivation(mode: Recipe['reference'], ch: string, i: number) {
  let ref = 'Ref';
  if (mode === 'laplacian') ref += i + 1;
  if (mode === 'contralateral' && !ch.endsWith('z')) ref = /[13579]$/.test(ch) ? 'A2' : 'A1';
  return 'EEG ' + ch + '-' + ref;
}

function field(value: string | number, width: number) {
  const text = String(value);
  if (text.length > width || /[^\x20-\x7e]/.test(text)) throw new Error('Invalid EDF+ header field.');
  return text.padEnd(width);
}

function header(recipe: Recipe, seconds: number, limits: number[], talBytes: number) {
  const count = CHANNELS.length + 1;
  const bytes = (count + 1) * 256;
  // Deliberate synthetic time origin. Names and free text never enter the header.
  const recording = 'Startdate 01-JAN-2000 X X EEG-Simulator Synthetic ' + recipe.reference;
  const base = field(0, 8) + field('X X X X', 80) + field(recording, 80) +
    '01.01.00' + '00.00.00' + field(bytes, 8) + field('EDF+C', 44) +
    field(seconds, 8) + field(1, 8) + field(count, 4);
  // EDF groups fields by property. The annotation channel always comes last.
  const group = (width: number, eeg: (i: number) => string | number, tal: string | number) =>
    CHANNELS.map((_, i) => field(eeg(i), width)).join('') + field(tal, width);
  return encoder.encode(base +
    group(16, i => derivation(recipe.reference, CHANNELS[i]!, i), 'EDF Annotations') +
    group(80, () => 'Simulated EEG', '') + group(8, () => 'uV', '') +
    group(8, i => -limits[i]!, -1) + group(8, i => limits[i]!, 1) +
    group(8, () => -MAX_CODE, -32768) + group(8, () => MAX_CODE, 32767) +
    group(80, () => '', '') + group(8, () => FS, talBytes / 2) + group(32, () => '', ''));
}

function annotations(events: Annotation[], seconds: number) {
  const records = Array.from({ length: seconds }, (_, s) => '+' + s + '\x14\x14\0');
  for (const { start, end, label } of events) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 ||
        start >= seconds * FS || end < start || end > seconds * FS ||
        !label.trim() || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(label)) {
      throw new Error('Invalid EDF+ annotation time or text.');
    }
    // One TAL in the onset record, even for intervals spanning multiple records.
    // At 256 Hz, sample times have finite, exact decimal representations.
    const duration = end === start ? '' : '\x15' + (end - start) / FS;
    records[Math.floor(start / FS)] += '+' + start / FS + duration + '\x14' + label + '\x14\0';
  }
  return records.map(text => encoder.encode(text));
}

/** Continuous EDF+ with one-second records. Maximum rounding error on each
 * lead is physicalLimit / (2 * MAX_CODE) µV, plus floating-point roundoff. */
export function edf({ signals, events, recipe }: Recording): Uint8Array<ArrayBuffer> {
  const seconds = durationOf(recipe);
  if (!DURATIONS.some(s => s === seconds) || signals.length !== CHANNELS.length ||
      signals.some(lead => lead.length !== seconds * FS)) {
    throw new Error('EDF+ needs a complete scalp recording matching the recipe.');
  }
  const limits = signals.map(physicalLimit);
  const tals = annotations(events, seconds);
  const talBytes = 2 * Math.ceil(Math.max(...tals.map(a => a.length)) / 2);
  const recordBytes = signals.length * FS * 2 + talBytes;
  if (recordBytes > MAX_RECORD_BYTES) throw new Error('Too many EDF+ annotations in one second.');
  const head = header(recipe, seconds, limits, talBytes);
  const out = new Uint8Array(head.length + seconds * recordBytes);
  out.set(head);
  const view = new DataView(out.buffer);
  let offset = head.length;
  for (let s = 0; s < seconds; s++) {
    for (const [c, lead] of signals.entries()) {
      const limit = limits[c]!;
      for (let i = s * FS; i < (s + 1) * FS; i++) {
        view.setInt16(offset, Math.round(lead[i]! / limit * MAX_CODE), true);
        offset += 2;
      }
    }
    out.set(tals[s]!, offset);
    offset += talBytes;
  }
  return out;
}
