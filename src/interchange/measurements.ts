import { CHANNELS } from '../core/generators/projection.ts';
import { createLab, type LabContext } from '../lab/engine.ts';
import { eventRows } from '../mixer/artifacts/events.ts';
import { createMixer, type MixResult } from '../mixer/engine.ts';
import { audible, FS, samplesOf, type Recipe, type Signals } from '../mixer/model.ts';
import type { Branch } from '../studio/project.ts';
import type { Annotation, Recording } from './types.ts';

/** Preserve the mixer's pre-reference event times. A marker occupies one
 * sample just as in Events CSV. Spindle onsets have no inferred duration. */
export function annotations(recipe: Recipe, mix: MixResult): Annotation[] {
  const events = eventRows(recipe, mix).map(({ id, kind, start, end, marker }) => ({
    start, end, kind, track: id as string, label: marker || kind + '/' + id,
  }));
  if (audible(recipe, 'spindles')) {
    for (const onset of mix.starts) {
      const start = Math.round(onset * FS);
      if (start >= 0 && start < samplesOf(recipe)) {
        events.push({ start, end: start, kind: 'onset', track: 'spindles', label: 'onset/spindles' });
      }
    }
  }
  return events.sort((a, b) => a.start - b.start);
}

export function recording(row: Branch, render = createMixer()): Recording {
  const { recipe } = row.experiment;
  const result = render(recipe, 'spindles');
  return { name: row.name, recipe, events: annotations(recipe, result), signals: result.mix };
}

export function measure(row: Branch) {
  const run = createLab();
  let input!: LabContext;
  const a = run(row.experiment, context => { input = context; });
  const b = run({ ...row.experiment, settings: row.b });
  return { a, b, raw: input.raw, render: input.render };
}

/** Round-trip decimal microvolts. Blanks are rejected outputs, never
 * missing rows. Emit chunks to limit peak memory on two-minute files. */
export function* signalChunks({ a, b, raw }: ReturnType<typeof measure>) {
  const layers: { key: string; signals: Signals; reject?: Uint8Array }[] = [
    { key: 'neural', signals: raw.neural }, { key: 'underlying', signals: raw.underlying },
    { key: 'mix', signals: raw.mix }, { key: 'a', signals: a.processed, reject: a.rejected },
    { key: 'b', signals: b.processed, reject: b.rejected },
  ];
  const header = ['sample', 'time_s', 'rejected_a', 'rejected_b',
    ...layers.flatMap(layer => CHANNELS.map(ch => layer.key + '_' + ch + '_uV'))];
  const lines = [header.join(',')];
  for (let i = 0; i < a.rejected.length; i++) {
    const fields: (string | number)[] = [i, i / FS, a.rejected[i]!, b.rejected[i]!];
    for (const layer of layers) {
      for (const lead of layer.signals) fields.push(layer.reject?.[i] ? '' : lead[i]!);
    }
    lines.push(fields.join(','));
    if (lines.length >= FS) {
      yield lines.join('\n') + '\n';
      lines.length = 0;
    }
  }
  if (lines.length) yield lines.join('\n') + '\n';
}

export function signalsCsv(row: Branch) {
  return Array.from(signalChunks(measure(row))).join('');
}

/** Channel-major, little-endian IEEE 754 throughout the archive. */
export function doubles(signals: Signals) {
  const bytes = new Uint8Array(signals.length * signals[0]!.length * Float64Array.BYTES_PER_ELEMENT);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const channel of signals) for (const value of channel) {
    view.setFloat64(offset, value, true);
    offset += Float64Array.BYTES_PER_ELEMENT;
  }
  return bytes;
}
