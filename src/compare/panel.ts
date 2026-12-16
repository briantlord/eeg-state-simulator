import './panel.css';
import { CHANNELS } from '../core/generators/projection.ts';
import { STATE_LABELS } from '../core/types/state.ts';
import { MAX_SEED } from '../core/validation.ts';
import { REFERENCE_LABEL } from '../analysis/referencing.ts';
import { defaults, MAX_THRESHOLD, type Experiment, type Settings, type Target } from '../lab/model.ts';
import { HIGH_PASS, LOW_PASS, NOTCH } from '../lab/filters.ts';
import { ARTIFACTS, audible, durationOf, IDS, LEAD, NAMES, type BaseId } from '../mixer/model.ts';
import { bands, MAX_TRIALS, MAX_VALUES, type Band, type Parameter, type Plan, type Request,
  type Response, type Row, type Trace } from './types.ts';
import { mountWaves, mountTradeoff } from './chart.ts';
import { csv, summarize, type Benchmark } from './report.ts';
import { showMetrics } from './display.ts';
import { layout } from './layout.ts';
import { spawnWorker } from '../ui/worker-client.ts';

const menus = { highpass: HIGH_PASS, lowpass: LOW_PASS, notch: NOTCH };
const filters = ['highpass', 'lowpass', 'notch'] as const;
const limits = [0, 30, 50, 90, 150]; // @lit-ok editable threshold sweep example in µV
const hz = (v: number) => v === 0 ? 'Off' : v + ' Hz';
const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
interface Single { plan: Plan; row: Row; trace: Trace }

function download(data: Benchmark) {
  const url = URL.createObjectURL(new Blob([csv(data)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'comparison-' + data.plan.recipe.state + '-' + data.plan.recipe.seed + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000); // @lit-ok delay for browser download
}

export function mountCompare(host: HTMLElement, changed: (a: Settings, b: Settings) => void) {
  host.innerHTML = layout;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#cmp-' + id)!;
  const select = (id: string) => get<HTMLSelectElement>(id);
  const button = (id: string) => get<HTMLButtonElement>(id);
  const input = (id: string) => get<HTMLInputElement>(id);
  const text = (id: string, value: string) => { get(id).textContent = value; };
  const draw = mountWaves(host);
  const plot = mountTradeoff(get('trade'), select('pair'), get('readout'));
  const sweep = select('sweep'), values = input('values'), trials = input('trials'), rank = input('rank');
  const threshold = input('b-threshold'), pad = input('b-pad'), fit = input('b-ica');
  const progress = get<HTMLProgressElement>('progress');

  for (const [i, name] of CHANNELS.entries()) select('lead').add(new Option(name, String(i)));
  for (const [name, { lo, hi }] of Object.entries(bands)) {
    select('band').add(new Option(name + ' · ' + lo + '–' + hi + ' Hz', name));
  }
  for (const id of IDS) select('source').add(new Option(NAMES[id], id));
  for (const key of filters) for (const v of menus[key]) select('b-' + key).add(new Option(hz(v), String(v)));
  trials.max = String(MAX_TRIALS);

  let base: Plan;
  let draft: Plan | undefined;
  let single: Single | undefined;
  const waiters = new Set<() => void>();
  function flushWaiters() {
    if (mode === 'single' || !waiters.size) return;
    for (const done of [...waiters]) {
      waiters.delete(done);
      done();
    }
  }
  let benchmark: Benchmark | undefined;
  let revision = 0, visible = false;
  let worker: Worker | undefined;
  let mode: 'single' | 'batch' | undefined;

  function sync(plan: Plan) {
    const { recipe, a, b, lead, source } = plan;
    const artifacts = ARTIFACTS.filter(id => audible(recipe, id)).map(id => NAMES[id]);
    text('record', [STATE_LABELS[recipe.state], durationOf(recipe) + ' s', REFERENCE_LABEL[recipe.reference],
      'Seed ' + recipe.seed, 'Artifacts ' + recipe.artifactSeed, artifacts.join(', ') || 'No added artifacts'].join(' · '));
    select('lead').value = String(lead);
    select('source').value = source;
    select('band').value = plan.band ?? 'alpha';
    select('target').value = a.target;
    for (const key of filters) {
      text('a-' + key, hz(a.filters[key]));
      select('b-' + key).value = String(b.filters[key]);
    }
    text('a-threshold', a.threshold ? String(a.threshold) : 'Off');
    text('a-pad', a.threshold ? String(a.padMs) : '—');
    text('a-ica', a.ica ? 'On' : 'Off');
    threshold.value = String(b.threshold);
    pad.value = String(b.padMs);
    pad.disabled = !b.threshold;
    fit.checked = b.ica;
  }

  function status(message: string, warning = false) {
    text('status', message);
    get('status').classList.toggle('cp-warn', warning);
  }
  function show(result: Single) {
    const { plan, row, trace } = result;
    sync(plan);
    get('result').hidden = false;
    showMetrics(host, plan, row);
    draw(trace, plan.recipe.timeline?.markers);
    const box = get('components');
    const focus = box.contains(document.activeElement) ? document.activeElement?.id : undefined;
    box.replaceChildren();
    get('ica-box').hidden = !plan.b.ica || !row.b.components;
    for (let i = 0; i < row.b.components; i++) {
      const label = document.createElement('label'), check = document.createElement('input');
      check.id = 'cmp-ic-' + (i + 1);
      check.type = 'checkbox';
      check.checked = plan.b.excluded.includes(i);
      check.onchange = () => edit(next => {
        next.b.excluded = Array.from(box.querySelectorAll('input')).flatMap((item, j) => item.checked ? [j] : []);
      });
      if (row.b.unconverged.includes(i + 1)) label.className = 'cp-warn';
      label.append(check, 'IC ' + (i + 1));
      box.append(label);
    }
    if (focus) document.getElementById(focus)?.focus({ preventScroll: true });
  }

  function sweepValues() {
    if (!sweep.value) return [];
    const tokens = values.value.trim().split(/[,\s]+/);
    if (!tokens.every(v => /^(?:\d+\.?\d*|\.\d+)$/.test(v))) return [];
    return tokens.map(Number);
  }
  function requiresConsent() {
    const newSeeds = trials.valueAsNumber > 1 && (base.a.excluded.length || base.b.excluded.length);
    const newFilters = sweep.value && sweep.value !== 'threshold' && base.b.excluded.length &&
      sweepValues().some(v => v !== base.b.filters[sweep.value as keyof Settings['filters']]);
    return !!(newSeeds || newFilters);
  }
  function describe() {
    const parameter = sweep.value as Parameter;
    get('range').hidden = !parameter;
    const consent = requiresConsent();
    get('consent').hidden = !consent;
    if (!consent) rank.checked = false;
    const total = trials.valueAsNumber * (parameter ? sweepValues().length : 1);
    const menu = parameter === 'threshold' ? 'integer limits from 0 to ' + MAX_THRESHOLD + ' µV'
      : parameter ? menus[parameter].join(', ') + ' Hz' : '';
    text('plan', [Number.isSafeInteger(total) && total > 0 ? total + (total === 1 ? ' pair' : ' pairs') : '',
      'Both seeds advance by one per trial. The first trial uses this recording.',
      menu && 'Choose up to ' + MAX_VALUES + ' distinct values from ' + menu + '. Zero is off.'].filter(Boolean).join(' · '));
  }
  function makeBenchmark() {
    const plan = structuredClone(base);
    plan.trials = trials.valueAsNumber;
    if (!Number.isInteger(plan.trials) || plan.trials < 1 || plan.trials > MAX_TRIALS) {
      throw new Error('Use 1 to ' + MAX_TRIALS + ' seed pairs.');
    }
    if (Math.max(plan.recipe.seed, plan.recipe.artifactSeed) + plan.trials - 1 > MAX_SEED) {
      throw new Error('The last trial exceeds the seed range. Choose fewer trials or a smaller seed.');
    }
    if (sweep.value) {
      const parameter = sweep.value as Parameter, list = sweepValues();
      if (!list.length || list.length > MAX_VALUES || new Set(list).size !== list.length ||
          list.some(v => parameter === 'threshold' ? !Number.isInteger(v) || v < 0 || v > MAX_THRESHOLD
            : !menus[parameter].includes(v))) {
        throw new Error('Use distinct values from the displayed range, separated by commas.');
      }
      plan.sweep = { parameter, values: list };
    }
    if (requiresConsent()) {
      if (!rank.checked) throw new Error('Confirm the ICA rank rule or clear the exclusions before refitting.');
      plan.rankRule = true;
    }
    return plan;
  }
  function clearBatch() {
    benchmark = undefined;
    get('batch').hidden = true;
    text('message', '');
    button('csv').disabled = true;
  }

  function busy(job: typeof mode) {
    mode = job;
    host.setAttribute('aria-busy', String(!!job));
    get('cancel').hidden = !job;
    get('stop').hidden = job !== 'batch';
    get('retry').hidden = !!job || !!single;
    progress.hidden = job !== 'batch';
    button('run').disabled = !!job || !single;
    button('csv').disabled = !!job || !benchmark;
    for (const item of [trials, sweep, values, rank]) item.disabled = !!job;
    get('components').inert = !!job;
    host.classList.toggle('cp-pending', job === 'single');
  }
  function stop() {
    revision++;
    draft = undefined;
    worker?.terminate();
    worker = undefined;
    busy(undefined);
  }
  function fail(message: string, warning = true) {
    const batch = mode === 'batch';
    stop();
    if (!batch) {
      sync(base);
      if (single) show(single);
    } else text('message', message);
    status(message, warning);
    flushWaiters();
  }
  function run(plan: Plan, job: 'single' | 'batch', notify = false) {
    stop();
    if (job === 'single') { draft = plan; sync(plan); }
    else {
      clearBatch();
      progress.removeAttribute('value');
      text('message', 'Starting benchmark…');
    }
    busy(job);
    status(job === 'single' ? 'Comparing matched samples…' : 'Running paired trials…');
    const ticket = revision;
    const rows: Row[] = [];
    try {
      const current = spawnWorker('compare');
      worker = current;
      current.onerror = current.onmessageerror = () => {
        if (ticket === revision) fail('Comparison worker failed. Retry the comparison.');
      };
      current.onmessage = ({ data }: MessageEvent<Response>) => {
        if (current !== worker || data.revision !== revision) return;
        if ('error' in data) return fail(data.error);
        if (job === 'single') {
          if (!data.trace) return fail('No trace was returned.');
          const changedSettings = !same(base.a, plan.a) || !same(base.b, plan.b);
          if (!same(base, plan)) { clearBatch(); rank.checked = false; }
          base = plan;
          single = { plan, row: data.row, trace: data.trace };
          stop();
          show(single);
          describe();
          status('Same recording · Change A in the lab or edit B here. Zero turns rejection off.');
          if (notify && changedSettings) changed(structuredClone(plan.a), structuredClone(plan.b));
          flushWaiters();
        } else {
          rows.push(data.row);
          progress.max = data.total;
          progress.value = data.done;
          const message = data.done + ' of ' + data.total + ' paired comparisons';
          status(message);
          text('message', message);
          if (data.done < data.total) return;
          benchmark = { plan, rows };
          stop();
          get('batch').hidden = false;
          text('variable', sweep.value ? sweep.selectedOptions[0]!.text : 'B setting');
          text('summary-title', plan.trials > 1 ? 'Medians across ' + plan.trials + ' seed pairs' : 'Paired results');
          text('breakdown', summarize(get('summary'), benchmark));
          plot(benchmark);
          text('message', 'Benchmark complete · Download CSV for individual trials and ICA warnings.');
        }
      };
      current.postMessage({ revision: ticket, plan } satisfies Request);
    } catch {
      fail('Could not start the comparison worker.');
    }
  }

  // Keep edits made while an earlier request is still computing. Only the
  // most recent successful pair may enter the shared project history.
  function edit(apply: (next: Plan) => void) {
    const next = structuredClone(draft ?? base);
    apply(next);
    run(next, 'single', true);
  }
  select('lead').onchange = () => edit(next => { next.lead = Number(select('lead').value); });
  select('source').onchange = () => edit(next => { next.source = select('source').value as BaseId; });
  select('band').onchange = () => edit(next => { next.band = select('band').value as Band; });
  select('target').onchange = () => edit(next => {
    next.a.target = next.b.target = select('target').value as Target;
  });
  for (const key of filters) select('b-' + key).onchange = () => edit(next => {
    next.b.filters[key] = Number(select('b-' + key).value);
    next.b.excluded = [];
  });
  fit.onchange = () => edit(next => { next.b.ica = fit.checked; next.b.excluded = []; });
  for (const item of [threshold, pad]) item.onchange = () => {
    if (!item.value || !item.validity.valid) {
      fail('Use a whole number from 0 to ' + item.max + '.');
      return;
    }
    edit(next => { next.b[item === threshold ? 'threshold' : 'padMs'] = item.valueAsNumber; });
  };
  button('copy').onclick = () => edit(next => { next.b = structuredClone(next.a); });
  button('reset-b').onclick = () => edit(next => { next.b = { ...defaults(), target: next.a.target }; });
  button('retry').onclick = () => run(base, 'single');
  button('cancel').onclick = button('stop').onclick = () => fail('Comparison canceled.', false);
  for (const field of [trials, values, rank]) field.oninput = () => { clearBatch(); describe(); };
  sweep.onchange = () => {
    const param = sweep.value as Parameter;
    values.value = (param === 'threshold' ? limits : menus[param] ?? []).join(', ');
    rank.checked = false;
    clearBatch();
    describe();
  };
  button('run').onclick = () => {
    try { run(makeBenchmark(), 'batch'); }
    catch (e) { text('message', e instanceof Error ? e.message : 'Invalid benchmark settings.'); }
  };
  button('csv').onclick = () => { if (benchmark && !mode) download(benchmark); };

  return {
    visible(enabled: boolean, experiment: Experiment, b: Settings) {
      if (enabled && visible && base && same(base.recipe, experiment.recipe) &&
          same(base.a, experiment.settings) && same(base.b, b)) return;
      visible = enabled;
      if (mode) fail('Comparison canceled.', false);
      const newRecipe = !base || !same(base.recipe, experiment.recipe);
      if (newRecipe || !same(base.a, experiment.settings) || !same(base.b, b)) {
        base = structuredClone({ recipe: experiment.recipe, a: experiment.settings, b, trials: 1,
          lead: newRecipe ? 0 : base.lead, source: newRecipe ? LEAD[experiment.recipe.state] as BaseId : base.source,
          band: newRecipe ? 'alpha' : base.band ?? 'alpha' });
        base.b.target = base.a.target;
        rank.checked = false;
        get('result').hidden = get('ica-status').hidden = get('ica-box').hidden = true;
        single = undefined;
        clearBatch();
      }
      if (!enabled) return;
      describe();
      if (!single) run(base, 'single');
      else show(single);
    },
    settled() { return mode !== 'single'; },
    whenSettled(fn: () => void) {
      if (mode !== 'single') {
        fn();
        return () => {};
      }
      waiters.add(fn);
      return () => { waiters.delete(fn); };
    },
    snapshot() {
      return !single || mode === 'single' ? undefined : structuredClone({
        plan: single.plan, row: single.row, ...(benchmark ? { benchmark } : {}),
      });
    },
  };
}
