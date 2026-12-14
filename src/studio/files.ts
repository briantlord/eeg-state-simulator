import pkg from '../../package.json' with { type: 'json' };
import { CHANNELS } from '../core/generators/projection.ts';
import { GENERATOR_VERSION } from '../core/registry.ts';
import { createLab } from '../lab/engine.ts';
import { readLabFile, report } from '../lab/export.ts';
import { parseExperiment, type Experiment, type Settings } from '../lab/model.ts';
import { createMixer } from '../mixer/engine.ts';
import { eventCsv } from '../mixer/artifacts/events.ts';
import { FS, type Signals } from '../mixer/model.ts';
import { active, branch, MAX_BRANCHES, NAME_LENGTH, same, type Branch, type Project } from './project.ts';

const SCHEMA = 'eeg-studio-v1';
export const FILE_LIMIT = 4194304; // @lit-ok bounded project JSON input, 4 MiB
export type Format = 'project' | 'signals' | 'events' | 'a' | 'b';
export type Request = { kind: 'open'; text: string } | { kind: Format; project: Project };
export type Reply = { project: Project } | { blob: Blob } | { error: string };

function excludedMaps(run: ReturnType<typeof createLab>, e: Experiment, settings: Settings) {
  if (!settings.excluded.length) return [];
  const fitted = run({ ...e, settings });
  return settings.excluded.map(i => Array.from(fitted.components[i]!.map));
}
export function saveProject(project: Project) {
  const run = createLab();
  const branches = project.branches.map(({ name, experiment, b }) => ({
    name, experiment, b,
    mapsA: excludedMaps(run, experiment, experiment.settings),
    mapsB: excludedMaps(run, experiment, b),
  }));
  return JSON.stringify({ schema: SCHEMA, app: pkg.version, generator: GENERATOR_VERSION, fsHz: FS,
    active: project.active, branches }, null, 2);
}

function checkMaps(run: ReturnType<typeof createLab>, e: Experiment, settings: Settings, maps: unknown) {
  if (!same(excludedMaps(run, e, settings), maps)) {
    throw new Error('ICA maps differ. Reopen the project in the original simulator and browser.');
  }
}

/** Validate the entire tree before making any branch visible. Legacy mixer
 * presets and processing reports become a single editable branch. */
export function openProject(text: string): Project {
  const value = JSON.parse(text);
  const run = createLab();
  if (value?.schema !== SCHEMA) {
    const file = readLabFile(text);
    checkMaps(run, file.experiment, file.experiment.settings, file.maps);
    return { active: 0, branches: [branch('Imported experiment', file.experiment, 'file')] };
  }
  const { app, generator, fsHz, active, branches } = value;
  if (app !== pkg.version || generator !== GENERATOR_VERSION || fsHz !== FS) {
    throw new Error('Use the original version to open this project.');
  }
  if (!Array.isArray(branches) || !branches.length || branches.length > MAX_BRANCHES ||
      !Number.isSafeInteger(active) || active < 0 || active >= branches.length) {
    throw new Error('Invalid project branches.');
  }
  const parsed: Branch[] = branches.map(row => {
    if (!row || typeof row.name !== 'string' || !row.name.trim() || row.name.length > NAME_LENGTH ||
        /[\u0000-\u001f]/.test(row.name)) throw new Error('Invalid experiment name.');
    const e = parseExperiment(row.experiment);
    const b = parseExperiment({ ...e, settings: row.b }).settings;
    if (b.target !== e.settings.target) throw new Error('The comparison needs one target.');
    checkMaps(run, e, e.settings, row.mapsA);
    checkMaps(run, e, b, row.mapsB);
    return { name: row.name, origin: 'file', experiment: e, b };
  });
  return { active, branches: parsed };
}

/** Full-precision common sample axis, including rejected times. The neural
 * and pre-artifact layers are always included, independent of scoring target. */
export function signalsCsv(row: Branch) {
  const run = createLab();
  const layers: { key: string; signals: Signals; reject?: Uint8Array }[] = [];
  const a = run(row.experiment, ({ raw }) => {
    layers.push({ key: 'neural', signals: raw.neural }, { key: 'underlying', signals: raw.underlying });
  });
  const b = run({ ...row.experiment, settings: row.b });
  layers.push({ key: 'mix', signals: a.contaminated },
    { key: 'a', signals: a.processed, reject: a.rejected },
    { key: 'b', signals: b.processed, reject: b.rejected });
  const header = ['sample', 'time_s', 'rejected_a', 'rejected_b',
    ...layers.flatMap(layer => CHANNELS.map(ch => layer.key + '_' + ch + '_uV'))];
  const lines = [header.join(',')];
  for (let i = 0; i < a.rejected.length; i++) {
    const fields: (string | number)[] = [i, i / FS, a.rejected[i]!, b.rejected[i]!];
    for (const layer of layers) {
      for (const lead of layer.signals) fields.push(layer.reject?.[i] ? '' : lead[i]!);
    }
    lines.push(fields.join(','));
  }
  return lines.join('\n') + '\n';
}

function serialize(kind: Format, project: Project) {
  const row = active(project);
  const { recipe } = row.experiment;
  if (kind === 'project') return saveProject(project);
  if (kind === 'signals') return signalsCsv(row);
  if (kind === 'events') return eventCsv(recipe, createMixer()(recipe, 'recording'));
  const e = kind === 'a' ? row.experiment : { ...row.experiment, settings: row.b };
  return JSON.stringify(report(e, createLab()(e), 0), null, 2);
}

export function serveProject(port: Pick<Worker, 'onmessage' | 'postMessage'>) {
  port.onmessage = ({ data }: MessageEvent<Request>) => {
    try {
      if (data.kind === 'open') {
        port.postMessage({ project: openProject(data.text) } satisfies Reply);
      } else {
        const type = data.kind === 'signals' || data.kind === 'events' ? 'text/csv' : 'application/json';
        port.postMessage({ blob: new Blob([serialize(data.kind, data.project)], { type }) } satisfies Reply);
      }
    } catch (err) {
      port.postMessage({ error: err instanceof Error ? err.message : 'File operation failed.' } satisfies Reply);
    }
  };
}
