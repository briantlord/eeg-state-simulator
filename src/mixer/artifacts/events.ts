import { ALL_CHANNELS } from '../../core/generators/projection.ts';
import type { MixResult } from '../engine.ts';
import { audible, FS, isArtifact, samplesOf, type Clip, type Recipe, type SourceId } from '../model.ts';

/** Marker labels are the one user-written CSV field. Quote embedded punctuation
 * and protect spreadsheet readers from treating a label as a formula. */
function labelCsv(label: string) {
  const safe = /^\s*[=+@-]/.test(label) ? "'" + label : label;
  return '"' + safe.replaceAll('"', '""') + '"';
}

/** Injected, pre-reference events. Coverage distinguishes ECG pickup from
 * R peaks. End indices are always exclusive. Preserve the legacy layout
 * for plain mixes. Timeline recordings also describe active source clips,
 * multipliers relative to strip gain, carrier ramps and user annotations. */
export function eventRows(recipe: Recipe, result: MixResult) {
  const { timeline } = recipe;
  const rows: { id: SourceId | ''; kind: string; start: number; end: number; clip: Clip | undefined; marker: string }[] = [];
  function add(id: SourceId | '', kind: string, start: number, end: number, clip?: Clip, marker = '') {
    rows.push({ id, kind, start, end, clip, marker });
  }
  for (const { id, spans, coverage } of result.annotations) {
    const continuous = id === 'ecg' || id === 'drift' || id === 'mains';
    if (continuous && !coverage) add(id, 'continuous', 0, samplesOf(recipe));
    if (id === 'ecg' || (!continuous && !coverage)) {
      for (const { start, end } of spans) add(id, id === 'ecg' ? 'r_peak' : 'event', start, end);
    }
  }
  if (timeline) {
    for (const clip of timeline.clips) {
      const id = clip.track;
      if (!audible(recipe, id)) continue;
      const kind = !isArtifact(id) ? 'source_clip'
        : id === 'ecg' || id === 'drift' || id === 'mains' ? 'continuous' : 'event';
      add(id, kind, clip.start, clip.end, clip);
    }
    for (const m of timeline.markers) add('', 'marker', m.sample, m.sample + 1, undefined, m.label);
  }
  return rows.sort((a, b) => a.start - b.start);
}

export function eventCsv(recipe: Recipe, result: MixResult) {
  const { timeline } = recipe;
  const lines = [[
    timeline ? 'track' : 'artifact', 'kind', 'raw_electrode', 'start_sample', 'end_sample_exclusive',
    'start_s', 'end_s_exclusive', 'fs_hz', 'state', 'seed', 'artifact_seed', 'reference', 'gain',
    ...(timeline ? ['gain_from', 'gain_to', 'fade_samples', 'hz_from', 'hz_to', 'marker'] : []),
  ].join(',')];
  for (const { id, kind, start, end, clip: c, marker } of eventRows(recipe, result)) {
    const strip = id ? recipe.strips[id] : undefined;
    const lead = strip?.params.lead;
    const electrode = lead !== undefined ? ALL_CHANNELS[lead] : id ? 'field' : '';
    lines.push([id, kind, electrode, start, end, start / FS, end / FS, FS,
      recipe.state, recipe.seed, recipe.artifactSeed, recipe.reference, strip?.gain,
      ...(timeline ? [c?.from, c?.to, c?.fade, c?.hzFrom, c?.hzTo, marker && labelCsv(marker)] : [])].join(','));
  }
  return lines.join('\n') + '\n';
}
