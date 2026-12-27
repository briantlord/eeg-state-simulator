import { CHANNELS } from '../core/generators/projection.ts';
import { scalarValue } from '../core/registry.ts';
import { FS, NAMES } from '../mixer/model.ts';
import { bands, type Metrics, type Plan, type Row } from './types.ts';
import { fixed, line, pct, uv } from './report.ts';

export function showMetrics(host: HTMLElement, plan: Plan, row: Row) {
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#cmp-' + id)!;
  const table = (id: string) => {
    const body = get<HTMLTableSectionElement>(id);
    body.replaceChildren();
    return body;
  };
  const { a, b, common, samples } = row;
  const text = (id: string, label: string) => { get(id).textContent = label; };
  text('common', common.toLocaleString() + ' of ' + samples.toLocaleString() + ' samples in common · ' +
    pct(common / samples) + ' · ' + fixed(common / FS) + ' s');
  const errors = table('errors'), coverage = table('coverage');
  line(errors, 'Input error', uv(a.score.before), uv(b.score.before));
  line(errors, 'Output error', uv(a.score.after), uv(b.score.after)).className = 'cp-focus';
  line(errors, 'Residual', uv(a.score.residual), uv(b.score.residual));
  line(errors, 'Neural distortion', uv(a.score.neuralChange), uv(b.score.neuralChange));
  line(errors, 'Relative distortion', pct(a.score.relativeChange), pct(b.score.relativeChange));
  line(errors, NAMES[plan.source] + ' change', uv(a.sourceChange), uv(b.sourceChange));
  line(errors, 'Relative source change', pct(a.sourceRelative), pct(b.sourceRelative));
  line(coverage, 'Time retained', pct(a.retained / samples), pct(b.retained / samples));
  line(coverage, 'Neural energy lost', pct(a.lostEnergy), pct(b.lostEnergy));
  text('note', !common ? 'No shared samples. Raise the rejection limits or turn rejection off.' :
    a.sourceRelative === null ? 'No retained energy in this source. Select another source.' :
    'Coverage and lost energy use the individual masks. Errors use the overlap.');
  get('note').classList.toggle('cp-warn', !common || a.sourceRelative === null);

  const band = plan.band ?? 'alpha', { lo, hi } = bands[band];
  text('focus', CHANNELS[plan.lead] + ' · ' + band + ' and events');
  text('events', lo + '–' + hi + ' Hz · ' + row.windows + ' intact spectral windows · ' +
    row.usableEvents + ' of ' + row.events + ' event windows intact');
  const features = table('features');
  line(features, 'Peak (Hz)', fixed(row.target.peak), fixed(a.spectrum.peak), fixed(b.spectrum.peak));
  line(features, 'Power (µV²)', fixed(row.target.power), fixed(a.spectrum.power), fixed(b.spectrum.power));
  line(features, 'Event error (µV)', '—', fixed(a.eventError), fixed(b.eventError));
  line(features, 'Peak shift (ms)', '—', fixed(a.timingMs), fixed(b.timingMs));
  text('method', `Band power and peak frequency use complete ${scalarValue('welch_nperseg') / FS} s Welch windows on the selected lead. Event error pools voltage differences within intact annotations. Peak shift averages absolute timing differences of the largest absolute voltage in each event. A flat trace has no peak time. Windows cover artifact spans, one second after spindle onsets and a quarter second on either side of cardiac markers and timeline notes. Overlapping events contribute separately.`);

  const note = (name: string, arm: Metrics, excluded: number[]) => {
    const numbers = excluded.map(i => i + 1);
    const warnings = arm.unconverged.length > 0 ? ' · Unconverged ' + arm.unconverged.join(', ') : '';
    return name + ' · ' + arm.components + ' ICs · ' +
      (numbers.length ? 'Excluded ' + numbers.join(', ') : 'No exclusions') + warnings;
  };
  const fit = get('ica-status');
  fit.hidden = !plan.a.ica && !plan.b.ica;
  fit.classList.toggle('cp-warn', !!(a.unconverged.length || b.unconverged.length));
  fit.textContent = [
    plan.a.ica && note('A', a, plan.a.excluded),
    plan.b.ica && note('B', b, plan.b.excluded),
  ].filter(Boolean).join('  /  ');
}
