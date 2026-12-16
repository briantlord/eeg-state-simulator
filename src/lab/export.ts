import pkg from '../../package.json' with { type: 'json' };
import { CHANNELS } from '../core/generators/projection.ts';
import { GENERATOR_VERSION } from '../core/registry.ts';
import { FS, samplesOf } from '../mixer/model.ts';
import { parseExperiment, type Experiment, type Result } from './model.ts';
import { compatibleLabReport, REPLAY_VERSION } from '../studio/compat.ts';

const REPORT = 'eeg-lab-report-v1';
export function report(experiment: Experiment, result: Result, channel: number) {
  return {
    schema: REPORT, app: pkg.version, replayVersion: REPLAY_VERSION, generator: GENERATOR_VERSION, experiment,
    lead: CHANNELS[channel], fsHz: FS, sampleCount: result.rejected.length, retained: result.retained,
    scoring: 'RMS in microvolts on retained samples. relativeChange and lostEnergy are fractions.',
    overall: result.overall,
    channels: CHANNELS.map((lead, c) => ({ lead, ...result.scores[c] })),
    icaFit: experiment.settings.ica ? {
      rank: result.components.length,
      unconverged: result.components.flatMap((component, i) => component.converged ? [] : [i]),
      excessKurtosis: result.components.map(component => component.kurtosis),
    } : null,
    // Store the fitted maps for excluded directions. A different decomposition
    // must never silently apply an old index to a new source.
    excludedMaps: experiment.settings.excluded.map(i => Array.from(result.components[i]!.map)),
  };
}

export interface Imported {
  experiment: Experiment;
  lead: number;
  maps: number[][];
}

/** Never display imported measurements. Rebuild the recording and score anew. */
export function readLabFile(text: string): Imported {
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || !('schema' in value) || value.schema !== REPORT) {
    const experiment = parseExperiment(value);
    if (experiment.settings.excluded.length) throw new Error('Excluded components need the original lab report.');
    return { experiment, lead: 0, maps: [] };
  }
  const file = value as Record<string, unknown>;
  // Phase 16 reports predate timelines. Their unchanged 30 s recipes can be
  // replayed, subject to the same exact exclusion-map check used for new fits.
  const compat = compatibleLabReport(file.app, file.replayVersion);
  if (!compat.ok || file.generator !== GENERATOR_VERSION) {
    throw new Error('Open this lab report with its original simulator version.');
  }
  const experiment = parseExperiment(file.experiment);
  if ((compat.legacyNoTimeline && experiment.recipe.timeline) || file.fsHz !== FS ||
      file.sampleCount !== samplesOf(experiment.recipe)) {
    throw new Error('The saved recording length or sampling rate does not match the experiment.');
  }
  const maps = file.excludedMaps;
  const lead = typeof file.lead === 'string' ? CHANNELS.indexOf(file.lead) : -1;
  if (lead < 0 || !Array.isArray(maps) || maps.length !== experiment.settings.excluded.length ||
      maps.some(row => !Array.isArray(row) || row.length !== CHANNELS.length || !row.every(Number.isFinite))) {
    throw new Error('Invalid lab lead or component maps.');
  }
  return { experiment, lead, maps };
}

export function sameExclusions(input: Imported, data: Result): boolean {
  return input.maps.every((row, i) => {
    const component = data.components[input.experiment.settings.excluded[i]!];
    return component && row.every((value, c) => value === component.map[c]);
  });
}

/** Keep all timestamps, with blanks for unavailable output values. */
export function traceCsv(data: Result, channel: number): string {
  const rows = ['sample,time_s,channel,rejected,target_uV,contaminated_uV,processed_uV,error_uV,residual_uV,target_distortion_uV,neural_change_uV'];
  const label = CHANNELS[channel]!;
  for (let i = 0; i < data.rejected.length; i++) {
    const values = [
      i, i / FS, label, data.rejected[i], data.target[channel]![i], data.contaminated[channel]![i],
    ];
    for (const signal of [data.processed, data.error, data.residual, data.distortion, data.neuralChange]) {
      values.push(data.rejected[i] ? '' : signal[channel]![i]);
    }
    rows.push(values.join(','));
  }
  return rows.join('\n') + '\n';
}
