import { ALL_CHANNELS } from '../../core/generators/projection.ts';
import type { MixResult } from '../engine.ts';
import { FS, N, type Recipe } from '../model.ts';

/** Injected, pre-reference events only. Coverage rows distinguish continuous
 * ECG pickup from its R markers. End indices are always exclusive. */
export function eventCsv(recipe: Recipe, result: MixResult) {
  const lines = [[
    'artifact', 'kind', 'raw_electrode', 'start_sample', 'end_sample_exclusive',
    'start_s', 'end_s_exclusive', 'fs_hz', 'state', 'seed', 'artifact_seed', 'reference', 'gain',
  ].join(',')];
  const rows = result.annotations.flatMap(({ id, spans }) => {
    const strip = recipe.strips[id];
    const label = strip.params.lead === undefined ? 'field' : ALL_CHANNELS[strip.params.lead]!;
    const render = (kind: string, start: number, end: number) => ({
      start, line: [id, kind, label, start, end, start / FS, end / FS, FS,
        recipe.state, recipe.seed, recipe.artifactSeed, recipe.reference, strip.gain].join(','),
    });
    const items = spans.map(({ start, end }) => render(id === 'ecg' ? 'r_peak' : 'event', start, end));
    if (id === 'ecg' || id === 'drift' || id === 'mains') items.unshift(render('continuous', 0, N));
    return items;
  });
  for (const { line } of rows.sort((a, b) => a.start - b.start)) lines.push(line);
  return lines.join('\n') + '\n';
}
