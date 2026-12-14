import pkg from '../../package.json' with { type: 'json' };
import { GENERATOR_VERSION } from '../core/registry.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { FS } from '../mixer/model.ts';
import type { Settings } from '../lab/model.ts';
import type { Metrics, Plan, Row } from './types.ts';

export interface Benchmark {
  plan: Plan;
  rows: Row[];
}

function fields(s: Settings, m: Metrics) {
  return {
    highpass_Hz: s.filters.highpass, lowpass_Hz: s.filters.lowpass, notch_Hz: s.filters.notch,
    threshold_uV: s.threshold, pad_ms: s.padMs, ica: Number(s.ica),
    excluded_ICs: s.excluded.map(i => i + 1).join(' '), ica_rank: m.components,
    unconverged_ICs: m.unconverged.join(' '), retained_samples: m.retained,
    lost_neural_energy_fraction: m.lostEnergy,
    input_error_uV: m.score.before, output_error_uV: m.score.after,
    residual_uV: m.score.residual, target_change_uV: m.score.distortion,
    neural_change_uV: m.score.neuralChange, relative_neural_change: m.score.relativeChange,
    source_change_uV: m.sourceChange, relative_source_change: m.sourceRelative,
    peak_Hz: m.spectrum.peak, power_uV2: m.spectrum.power, timing_MAE_ms: m.timingMs,
    event_error_uV: m.eventError,
  };
}

function prefix(key: string, values: ReturnType<typeof fields>) {
  return Object.fromEntries(Object.entries(values).map(([name, value]) => [key + '_' + name, value]));
}

/** One row per paired trial, not a table of marginal averages. Only registered
 * names and numeric settings enter these fields. No free-text marker labels. */
export function csv({ plan, rows }: Benchmark) {
  const lines: string[] = [];
  for (const row of rows) {
    const b = structuredClone(plan.b);
    if (plan.sweep && row.value !== null) {
      if (plan.sweep.parameter === 'threshold') b.threshold = row.value;
      else b.filters[plan.sweep.parameter] = row.value;
    }
    const record = {
      app: pkg.version, generator: GENERATOR_VERSION, state: plan.recipe.state, reference: plan.recipe.reference,
      seed: row.seed, artifact_seed: row.artifactSeed, target: plan.a.target, lead: CHANNELS[plan.lead],
      source: plan.source, band: plan.band ?? 'alpha', fs_Hz: FS, samples: row.samples,
      parameter: plan.sweep?.parameter ?? '', value: row.value, rank_rule: Number(!!plan.rankRule),
      shared_samples: row.common, events: row.events, shared_events: row.usableEvents,
      shared_welch_windows: row.windows, target_peak_Hz: row.target.peak, target_power_uV2: row.target.power,
      ...prefix('A', fields(plan.a, row.a)), ...prefix('B', fields(b, row.b)),
    };
    if (!lines.length) lines.push(Object.keys(record).join(','));
    lines.push(Object.values(record).join(','));
  }
  return lines.join('\n') + '\n';
}

export const pct = (v: number | null) => v === null ? '—' : (100 * v).toFixed(1) + '%';
export const fixed = (v: number | null) => v === null ? '—' : v.toFixed(2);
export const uv = (v: number | null) => v === null ? '—' : fixed(v) + ' µV';

export function line(body: HTMLTableSectionElement, label: string, ...cells: string[]) {
  const row = body.insertRow();
  const th = document.createElement('th');
  th.scope = 'row';
  th.textContent = label;
  row.append(th);
  for (const value of cells) row.insertCell().textContent = value;
  return row;
}

function median(entries: (number | null)[]) {
  const values = entries.filter((x): x is number => x !== null).sort((x, y) => x - y);
  if (!values.length) return null;
  const i = Math.floor(values.length / 2);
  return (values[i]! + values[values.length - i - 1]!) / 2;
}

export function summarize(body: HTMLTableSectionElement, { plan, rows }: Benchmark) {
  body.replaceChildren();
  const suffix = plan.sweep?.parameter === 'threshold' ? ' µV' : ' Hz';
  const values = plan.sweep?.values ?? [null];
  for (const value of values) {
    const group = rows.filter(r => r.value === value);
    const valid = group.filter(r => r.common > 0);
    line(body, value === null ? 'Fixed' : value === 0 ? 'Off' : value + suffix,
      valid.length + '/' + group.length, pct(median(group.map(r => r.common / r.samples))),
      fixed(median(valid.map(r => r.a.score.after))), fixed(median(valid.map(r => r.b.score.after))),
      fixed(median(valid.map(r => r.b.score.residual))), fixed(median(valid.map(r => r.b.score.neuralChange))),
      pct(median(group.map(r => r.a.retained / r.samples))), pct(median(group.map(r => r.b.retained / r.samples))));
  }
  const empty = rows.filter(r => !r.common).length;
  const warnings = rows.filter(r => r.a.unconverged.length || r.b.unconverged.length).length;
  return [
    rows.length + (rows.length === 1 ? ' comparison' : ' comparisons'),
    'Error and distortion in µV RMS',
    empty ? empty + ' without shared samples' : '',
    warnings ? warnings + ' with unconverged ICs' : '',
    plan.rankRule ? 'ICA rank rule applied' : '',
  ].filter(Boolean).join(' · ');
}
