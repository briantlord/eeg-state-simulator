import pkg from '../../package.json' with { type: 'json' };
import { GENERATOR_VERSION } from '../core/registry.ts';
import { createLab } from '../lab/engine.ts';
import { readLabFile } from '../lab/export.ts';
import { parseExperiment, type Experiment, type Settings } from '../lab/model.ts';
import { createMixer } from '../mixer/engine.ts';
import { FS } from '../mixer/model.ts';
import { branch, MAX_BRANCHES, NAME_LENGTH, same, type Branch, type Project } from './project.ts';
import { compatibleProject, REPLAY_VERSION } from './compat.ts';

const SCHEMA = 'eeg-studio-v1';
export const FILE_LIMIT = 4194304; // @lit-ok bounded project JSON input, 4 MiB

/** Share one mixer and cache ICA component maps by (recipe, filters) so
 * multi-branch saves/opens never refit identical observations. */
function mapLookup() {
  const run = createLab(createMixer());
  const cache = new Map<string, number[][]>();
  return (e: Experiment, settings: Settings): number[][] => {
    if (!settings.excluded.length) return [];
    const key = JSON.stringify([e.recipe, settings.filters]);
    let allMaps = cache.get(key);
    if (!allMaps) {
      const fitted = run({ ...e, settings: { ...settings, excluded: [] } });
      allMaps = fitted.components.map((c) => Array.from(c.map));
      cache.set(key, allMaps);
    }
    return settings.excluded.map((i) => {
      const map = allMaps![i];
      if (!map) throw new Error('Invalid ICA component index.');
      return map;
    });
  };
}

export function saveProject(project: Project) {
  const excludedMaps = mapLookup();
  const branches = project.branches.map(({ name, experiment, b }) => ({
    name, experiment, b,
    mapsA: excludedMaps(experiment, experiment.settings),
    mapsB: excludedMaps(experiment, b),
  }));
  return JSON.stringify({
    schema: SCHEMA,
    app: pkg.version,
    replayVersion: REPLAY_VERSION,
    generator: GENERATOR_VERSION,
    fsHz: FS,
    active: project.active,
    branches,
  }, null, 2);
}

function checkMaps(
  excludedMaps: ReturnType<typeof mapLookup>,
  e: Experiment,
  settings: Settings,
  maps: unknown,
) {
  if (!same(excludedMaps(e, settings), maps)) {
    throw new Error('ICA maps differ. Reopen the project in the original simulator and browser.');
  }
}

/** Validate the entire tree before making any branch visible. Legacy mixer
 * presets and processing reports become a single editable branch. */
export function openProject(text: string): Project {
  const value = JSON.parse(text);
  const excludedMaps = mapLookup();
  if (value?.schema !== SCHEMA) {
    const file = readLabFile(text);
    checkMaps(excludedMaps, file.experiment, file.experiment.settings, file.maps);
    return { active: 0, branches: [branch('Imported experiment', file.experiment, 'file')] };
  }
  const { app, replayVersion, generator, fsHz, active, branches } = value;
  if (!compatibleProject(app, replayVersion) || generator !== GENERATOR_VERSION || fsHz !== FS) {
    throw new Error('Use the original version to open this project.');
  }
  if (!Array.isArray(branches) || !branches.length || branches.length > MAX_BRANCHES ||
      !Number.isSafeInteger(active) || active < 0 || active >= branches.length) {
    throw new Error('Invalid project branches.');
  }
  const parsed: Branch[] = branches.map((row) => {
    if (!row || typeof row.name !== 'string' || !row.name.trim() || row.name.length > NAME_LENGTH ||
        /[\u0000-\u001f]/.test(row.name)) throw new Error('Invalid experiment name.');
    const e = parseExperiment(row.experiment);
    const b = parseExperiment({ ...e, settings: row.b }).settings;
    if (b.target !== e.settings.target) throw new Error('The comparison needs one target.');
    checkMaps(excludedMaps, e, e.settings, row.mapsA);
    checkMaps(excludedMaps, e, b, row.mapsB);
    return { name: row.name, origin: 'file', experiment: e, b };
  });
  return { active, branches: parsed };
}
