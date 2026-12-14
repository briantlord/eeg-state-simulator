import pkg from '../../package.json' with { type: 'json' };
import { GENERATOR_VERSION } from '../core/registry.ts';
import { createLab } from '../lab/engine.ts';
import { readLabFile } from '../lab/export.ts';
import { parseExperiment, type Experiment, type Settings } from '../lab/model.ts';
import { FS } from '../mixer/model.ts';
import { branch, MAX_BRANCHES, NAME_LENGTH, same, type Branch, type Project } from './project.ts';

const SCHEMA = 'eeg-studio-v1';
export const FILE_LIMIT = 4194304; // @lit-ok bounded project JSON input, 4 MiB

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
  if ((app !== pkg.version && app !== '0.50.0') || generator !== GENERATOR_VERSION || fsHz !== FS) {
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
