import './panel.css';
import { REFERENCE_LABEL } from '../analysis/referencing.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { STATE_LABELS } from '../core/types/state.ts';
import { ARTIFACTS, audible, FS, NAMES, type Recipe } from '../mixer/model.ts';
import { mountChart } from './chart.ts';
import { mountComponents } from './components.ts';
import type { Request } from './engine.ts';
import { studioWorker } from '../ui/worker-client.ts';
import { readLabFile, report, sameExclusions, traceCsv, type Imported } from './export.ts';
import { HIGH_PASS, LOW_PASS, NOTCH } from './filters.ts';
import { layout } from './layout.ts';
import { defaults, example, EXAMPLES, experiment, MAX_PADDING, MAX_THRESHOLD,
  type Example, type Experiment, type Result, type Target } from './model.ts';

function download(file: string, type: string, contents: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([contents], { type }));
  a.download = file;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000); // @lit-ok allow the browser to start the download
}

const percent = (x: number | null) => x === null ? '—' : (100 * x).toFixed(1) + '%';
const number = (x: number | null) => x === null ? '—' : x.toFixed(2);
const uv = (x: number | null) => x === null ? '—' : number(x) + ' µV';
const filterMenu = { highpass: HIGH_PASS, lowpass: LOW_PASS, notch: NOTCH };
const filterKeys = ['highpass', 'lowpass', 'notch'] as const;

export function mountLab(host: HTMLElement, mixer: () => Recipe | undefined, edit: () => void,
  changed: (next: Experiment, origin: string) => void) {
  host.innerHTML = layout;
  const compare = document.createElement('button');
  compare.id = 'lab-compare';
  compare.textContent = 'Compare A/B →';
  compare.title = 'Use this pipeline as A and compare it with B';
  host.querySelector('.pl-bar')!.append(compare);
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#lab-' + id)!;
  const button = (id: string) => get<HTMLButtonElement>(id);
  const select = (id: string) => get<HTMLSelectElement>(id);
  const input = (id: string) => get<HTMLInputElement>(id);
  const text = (id: string, value: string) => { get(id).textContent = value; };
  const chart = mountChart(get('chart'));
  const source = select('input');
  const mixerOption = new Option('Current mixer', 'mixer');
  const fileOption = new Option('Opened file', 'file');
  source.add(mixerOption);
  for (const [id, label] of Object.entries(EXAMPLES)) source.add(new Option(label, id));
  fileOption.disabled = fileOption.hidden = true;
  source.add(fileOption);
  for (const [index, label] of CHANNELS.entries()) select('lead').add(new Option(label, String(index)));
  for (const key of filterKeys) for (const v of filterMenu[key]) {
    select(key).add(new Option(v ? v + ' Hz' : 'Off', String(v)));
  }
  input('threshold').max = String(MAX_THRESHOLD);
  input('padding').max = String(MAX_PADDING);
  let visible = false, all = true, channel = 0;
  let state: Experiment;
  let data: Result | undefined;
  let ticket: number | undefined, pending = false, revision = 0;
  const waiters = new Set<() => void>();
  function flushWaiters() {
    if (pending || !waiters.size) return;
    for (const done of [...waiters]) {
      waiters.delete(done);
      done();
    }
  }
  let restore: Imported | undefined;
  // Preserve committed settings even while a branch's first result is pending.
  let committed: { state: Experiment; data?: Result; channel: number; source: string } | undefined;
  const inspector = mountComponents(get('components'), indices => {
    state.settings.excluded = indices;
    refresh();
  });

  function status(message: string, error = false) {
    text('status', message);
    get('status').classList.toggle('pl-danger', error);
  }
  function busy(value: boolean) {
    host.setAttribute('aria-busy', String(value));
    button('cancel').hidden = !value;
    button('save').disabled = button('csv').disabled = value || !data;
    get('components').inert = value;
    button('open').disabled = value;
    compare.disabled = value || !data;
    button('inspect').disabled = value;
    host.classList.toggle('pl-empty', !data);
  }
  function score() {
    if (!data) return;
    const N = data.rejected.length;
    const s = all ? data.overall : data.scores[channel]!;
    const label = CHANNELS[channel]!;
    text('one', label);
    button('all').setAttribute('aria-pressed', String(all));
    button('one').setAttribute('aria-pressed', String(!all));
    text('before', uv(s.before));
    text('after', uv(s.after));
    text('residual', uv(s.residual));
    text('change', uv(s.neuralChange));
    text('retained', percent(data.retained / N));
    text('energy', s.lostEnergy === null ? 'No neural energy' : percent(s.lostEnergy) + ' neural energy rejected');
    text('relative', s.relativeChange === null ? 'No retained neural signal' : percent(s.relativeChange) + ' of neural RMS');
    text('count', `${data.retained.toLocaleString()} / ${N.toLocaleString()} samples retained`);
    const diff = s.after === null || s.before === null ? null : s.after - s.before;
    text('delta', diff === null ? 'No retained samples' : Math.abs(diff) < 0.005 // @lit-ok half a displayed unit
      ? 'No measurable change' : uv(Math.abs(diff)) + (diff > 0 ? ' higher' : ' lower'));
    get('after').classList.toggle('pl-danger', diff !== null && diff > 0);
    get('after').classList.toggle('pl-good', diff !== null && diff < 0);
    text('reading', !data.retained ? 'All samples were rejected. Raise the limit or turn rejection off to measure error.' :
      `${all ? 'All leads' : label} · Target change ${uv(s.distortion)} RMS. ${data.retained < N ?
        'Both error scores exclude the shaded intervals.' : `Errors use the full ${N / FS} seconds.`}`);
  }
  function showLead() {
    select('lead').value = String(channel);
    if (committed && host.getAttribute('aria-busy') !== 'true') committed.channel = channel;
    text('trace-title', CHANNELS[channel]! + ' · Matched traces');
    text('csv', CHANNELS[channel]! + ' CSV ↓');
    if (!data) return;
    chart.show(data, channel, committed?.state.recipe.timeline?.markers);
    score();
  }
  function draw() {
    if (!data) return;
    showLead();
    get('rows').replaceChildren(...data.scores.map((s, i) => {
      const row = document.createElement('tr');
      const pick = document.createElement('button');
      pick.textContent = CHANNELS[i]!;
      pick.onclick = () => {
        channel = i;
        showLead();
        select('lead').focus();
      };
      row.insertCell().append(pick);
      for (const value of [number(s.before), number(s.after), number(s.residual), number(s.distortion),
        number(s.neuralChange), percent(s.relativeChange), percent(s.lostEnergy)]) row.insertCell().textContent = value;
      return row;
    }));
    const count = data.components.length;
    get('inspector').hidden = button('inspect').hidden = !count;
    if (count) inspector.show(data.components, state.settings.excluded);
    const failed = data.components.filter(ic => !ic.converged).length;
    text('fit', !state.settings.ica ? 'Fit the filtered mixture, then choose components to exclude.' :
      !count ? 'No varying components to separate.' :
      `${count} components · ${state.settings.excluded.length} excluded` +
        (failed ? ` · ${failed} unconverged` : ''));
    status(!data.retained ? 'No retained samples' : data.recording && state.settings.target === 'underlying' ?
      'Target includes the Recording layer' : 'Target contains neural tracks only');
  }

  function sync() {
    const { recipe, settings } = state;
    const added = ARTIFACTS.filter(id => audible(recipe, id)).map(id => NAMES[id]);
    text('record', [STATE_LABELS[recipe.state], 'Seed ' + recipe.seed, REFERENCE_LABEL[recipe.reference],
      added.length ? added.join(', ') : 'No added artifacts'].join(' · '));
    select('target').value = settings.target;
    for (const key of filterKeys) select(key).value = String(settings.filters[key]);
    button('ica').setAttribute('aria-pressed', String(settings.ica));
    text('ica', settings.ica ? 'Disable ICA' : 'Fit ICA');
    input('threshold').value = String(settings.threshold);
    input('padding').value = String(settings.padMs);
    input('padding').disabled = !settings.threshold;
    text('limit', settings.threshold ? settings.threshold + ' µV' : 'Off');
    text('pad', settings.padMs + ' ms');
    input('threshold').setAttribute('aria-valuetext', get('limit').textContent!);
    input('padding').setAttribute('aria-valuetext', get('pad').textContent!);
  }
  function stop(hard = false) {
    if (hard) studioWorker.cancel(ticket);
    else studioWorker.discard(ticket);
    ticket = undefined;
    pending = false;
  }
  function revert(message: string, error: boolean, hard = false) {
    stop(hard);
    restore = undefined;
    revision++;
    if (committed) {
      state = structuredClone(committed.state);
      data = committed.data;
      channel = committed.channel;
      select('lead').value = String(channel);
      source.value = committed.source;
      sync();
    }
    if (data) draw();
    else get('inspector').hidden = button('inspect').hidden = true;
    busy(false);
    status(message, error);
    flushWaiters();
  }
  function submit() {
    if (!visible || pending) return;
    pending = true;
    const sent = revision;
    ticket = studioWorker.send('lab', { revision: sent, experiment: state } satisfies Request, reply => {
      ticket = undefined;
      pending = false;
      if (reply.revision !== revision) return submit();
      if ('error' in reply) return revert(reply.error, true);
      if (restore && !sameExclusions(restore, reply.result)) {
        return revert('The fitted ICA maps differ. Reopen the report in the original browser.', true);
      }
      restore = undefined;
      data = reply.result;
      committed = { state: structuredClone(state), data, channel, source: source.value };
      changed(structuredClone(state), source.value);
      busy(false);
      draw();
      flushWaiters();
    }, () => revert('Lab worker failed. Reset to retry.', true));
  }
  function refresh() {
    revision++;
    sync();
    busy(true);
    status(state.settings.ica ? 'Processing with ICA…' : 'Processing matched signals…');
    submit();
  }
  function load(next: Experiment, origin: string, lead: number, imported?: Imported) {
    if (pending) stop();
    restore = imported;
    state = next;
    source.value = origin;
    channel = lead;
    select('lead').value = String(channel);
    get('inspector').hidden = button('inspect').hidden = true;
    input('ic-truth').checked = false;
    refresh();
  }
  function loadMixer() {
    const recipe = mixer();
    if (recipe) load(experiment(recipe), 'mixer', channel);
  }
  source.onchange = () => {
    if (source.value === 'mixer') return loadMixer();
    const name = source.value as Example;
    const lead = name === 'motion' ? 'T3' : name === 'drift' ? 'Pz' : 'Fp1';
    load(example(name), name, CHANNELS.indexOf(lead));
  };
  button('mixer').onclick = edit;
  select('target').onchange = () => {
    state.settings.target = select('target').value as Target;
    refresh();
  };
  select('lead').onchange = () => { channel = Number(select('lead').value); showLead(); };
  button('all').onclick = () => { all = true; score(); };
  button('one').onclick = () => { all = false; score(); };
  for (const key of filterKeys) select(key).onchange = () => {
    state.settings.filters[key] = Number(select(key).value);
    state.settings.excluded = [];
    restore = undefined;
    refresh();
  };
  input('threshold').oninput = () => { state.settings.threshold = Number(input('threshold').value); refresh(); };
  input('padding').oninput = () => { state.settings.padMs = Number(input('padding').value); refresh(); };
  button('ica').onclick = () => {
    state.settings.ica = !state.settings.ica;
    state.settings.excluded = [];
    restore = undefined;
    refresh();
  };
  button('inspect').onclick = () => get('ic-title').focus();
  button('return').onclick = () => select('lead').focus();
  button('reset').onclick = () => {
    if (pending) stop(true);
    restore = undefined;
    state.settings = defaults();
    refresh();
  };
  button('cancel').onclick = () => revert('Processing canceled.', false, true);

  button('save').onclick = () => {
    if (!data || button('save').disabled) return;
    download('lab-' + state.recipe.state + '-' + state.recipe.seed + '.json', 'application/json',
      JSON.stringify(report(state, data, channel), null, 2));
  };
  button('csv').onclick = () => {
    if (!data || button('csv').disabled) return;
    download(`lab-${state.recipe.state}-${state.recipe.seed}-${CHANNELS[channel]}.csv`, 'text/csv', traceCsv(data, channel));
  };
  button('open').onclick = () => input('file').click();
  input('file').onchange = async () => {
    const file = input('file').files?.[0];
    input('file').value = '';
    if (!file || button('open').disabled) return;
    const ticket = ++revision;
    try {
      if (file.size > 262144) throw new Error('Choose a preset or report up to 256 KiB.'); // @lit-ok bounded JSON input
      const imported = readLabFile(await file.text());
      if (ticket === revision) load(imported.experiment, 'file', imported.lead, imported);
    } catch (err) {
      if (ticket === revision) status(err instanceof Error ? err.message : 'Could not open file.', true);
    }
  };

  return {
    visible(enabled: boolean, active: Experiment, origin: string) {
      visible = enabled;
      if (!enabled) {
        revision++;
        stop();
        flushWaiters();
        return;
      }
      if (pending) {
        revision++;
        stop();
      }
      mixerOption.disabled = !mixer();
      if (committed?.data && JSON.stringify(committed.state) === JSON.stringify(active)) {
        state = structuredClone(committed.state);
        restore = undefined;
        channel = committed.channel;
        source.value = committed.source = origin;
        data = committed.data;
        sync();
        busy(false);
        draw();
      } else {
        // Discard results belonging to another branch, even if this job is canceled.
        committed = { state: structuredClone(active), channel, source: origin };
        data = undefined;
        load(structuredClone(active), origin, channel);
      }
    },
    whenSettled(fn: () => void) {
      if (!pending) {
        fn();
        return () => {};
      }
      waiters.add(fn);
      return () => { waiters.delete(fn); };
    },
  };
}
