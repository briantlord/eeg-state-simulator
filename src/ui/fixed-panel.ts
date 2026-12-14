import './fixed.css';
import { STATE_IDS, STATE_LABELS, type StateId } from '../core/types/state.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { enumValue, scalarValue, uiDomain } from '../core/registry.ts';
import { assertSeed, MAX_SEED } from '../core/validation.ts';
import { isRegionalModel } from '../core/spectrum.ts';
import { REFERENCE_LABEL, type ReferenceMode } from '../analysis/referencing.ts';
import { comparisonInterval, type ComparisonSpec } from '../analysis/fixed-comparison.ts';
import { fixedElement as el, input, select, mountFixedView } from './fixed-view.ts';
import { sleepModelLabel, type FullBandOptions } from './fullband.ts';
import type { FixedRecipe, RecordingIdentity, ComparisonReport } from './fixed-export.ts';
import type { FixedCommand, FixedReply } from './fixed-worker.ts';
import type { Recipe } from '../mixer/model.ts';
import { editableFixed } from './fixed-bridge.ts';

function choices(name: string, values: readonly (string | number)[], selected: string | number) {
  const control = select(name);
  for (const item of values) control.add(new Option(String(item), String(item)));
  control.value = String(selected);
}

function setupOptions() {
  for (const state of STATE_IDS) select('state').add(new Option(STATE_LABELS[state], state));
  const models = document.getElementById('spectral-model') as HTMLSelectElement;
  for (const option of models.options) select('model').add(new Option(option.text, option.value));
  for (const freq of enumValue('line_freq')) select('line').add(new Option(freq + ' Hz', String(freq)));
  const durations = enumValue('isf_overview_duration_options');
  choices('duration', durations, durations[1]!);
  input('seed').max = input('participant').max = String(MAX_SEED);
  const update = () => {
    const state = select('state').value;
    select('model').disabled = state.startsWith('wake');
    const show = state === 'n3' && isRegionalModel(select('model').value);
    input('participant').disabled = el('participant-label').hidden = !show;
  };
  select('state').addEventListener('change', update);
  select('model').addEventListener('change', update);
  return (options: FullBandOptions) => {
    const o = options.compose!;
    select('state').value = options.state;
    select('duration').value = String(options.durationS);
    input('seed').valueAsNumber = options.seed;
    select('model').value = o.spectralModel ?? 'reference';
    select('reference').value = options.reference;
    input('participant').value = String(o.participantSeed ?? '');
    select('resp').value = o.respirationMode!;
    select('line').value = o.lineNoise ? String(o.lineFreqHz) : '0';
    input('movement').checked = !!o.movementArtifact;
    input('isf').checked = !!o.infraSlowCortical;
    input('modulation').checked = !!o.infraSlowModulation;
    update();
  };
}

function recipeFromForm(): FixedRecipe {
  const seed = input('seed').valueAsNumber;
  assertSeed(seed);
  const state = select('state').value as StateId;
  const model = select('model').value;
  const spectralModel = !state.startsWith('wake') &&
    (model === 'hmc-v3' || model === 'hmc-v4' || isRegionalModel(model)) ? model : undefined;
  const participant = input('participant');
  const participantSeed = participant.disabled || participant.value === '' ? undefined : participant.valueAsNumber;
  if (participantSeed !== undefined) assertSeed(participantSeed);
  const freq = Number(select('line').value);
  return { seed, state, durationS: Number(select('duration').value), compose: {
    ...(spectralModel ? { spectralModel } : {}),
    ...(participantSeed === undefined ? {} : { participantSeed }),
    respirationMode: select('resp').value === 'regular' ? 'regular' : 'natural',
    movementArtifact: input('movement').checked,
    infraSlowCortical: input('isf').checked,
    infraSlowModulation: input('modulation').checked,
    lineNoise: freq !== 0, lineFreqHz: freq || Number(enumValue('line_freq').at(-1)),
  } };
}

function describeRecord(identity: RecordingIdentity) {
  const { recipe, resolvedOptions: o, rawSha256, durationS, fs } = identity;
  const title = sleepModelLabel(o.spectralModel, recipe.state, o.participantSeed);
  el('title').textContent = `${STATE_LABELS[recipe.state]} · ${title} · Seed ${recipe.seed} · ${durationS} s at ${fs} Hz`;
  el('id').textContent = 'EEG SHA-256  ' + rawSha256.slice(0, 12) + '…'; // @lit-ok display digest prefix
  el('id').title = rawSha256;
  const on = (v: boolean | undefined) => v ? 'on' : 'off';
  el('options').textContent = `Breathing ${o.respirationMode} · Movement ${on(o.movementArtifact)} · ` +
    `Infra-slow voltage ${on(o.infraSlowCortical)} · Modulation ${on(o.infraSlowModulation)} · ` +
    `Mains ${o.lineNoise ? o.lineFreqHz + ' Hz' : 'off'}`;
  input('end').max = input('start').max = String(durationS);
  input('end').value = String(durationS);
  input('start').value = '0';
}

function readSpec(identity: RecordingIdentity): ComparisonSpec {
  const cutoff = (arm: string) => input('hp-' + arm).valueAsNumber === 0 ? null : input('hp-' + arm).valueAsNumber;
  for (const control of el('controls').querySelectorAll('input')) {
    if (!control.validity.valid) throw new Error('Check the cutoffs and crop. All fields must be within the recording and filter limits.');
  }
  const spec = {
    reference: select('reference').value as ReferenceMode, channel: select('channel').value,
    highpassA: cutoff('a'), highpassB: cutoff('b'),
    start: Math.round(input('start').valueAsNumber * identity.fs),
    end: Math.round(input('end').valueAsNumber * identity.fs),
  };
  comparisonInterval(identity.sampleCount, spec);
  return spec;
}

function download(name: string, blob: Blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000); // @lit-ok allow browser to acquire a large download
}

export function mountFixedPanel(readLive: () => FullBandOptions, onCompose?: (recipe: Recipe) => void) {
  const host = el('mode');
  const view = mountFixedView();
  const initial = setupOptions();
  let initialized = false;
  let current: Worker | undefined;
  let building: Worker | undefined;
  let identity: RecordingIdentity | undefined;
  let report: ComparisonReport | undefined;
  let serial = 0;
  let generations = 0;
  let inFlight = false;
  let queued: ComparisonSpec | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const handoff = document.createElement('div');
  handoff.className = 'fx-line';
  const editMix = document.createElement('button');
  editMix.type = 'button';
  editMix.id = 'fixed-compose';
  editMix.textContent = 'Edit in Compose →';
  editMix.disabled = true;
  const explain = document.createElement('span');
  explain.id = 'fixed-compose-info';
  editMix.setAttribute('aria-describedby', explain.id);
  handoff.append(explain, editMix);
  if (onCompose) el('results').prepend(handoff);
  editMix.onclick = () => {
    if (!report || building || el('results').hidden || editMix.disabled) return;
    const recipe = editableFixed(report);
    if (recipe) onCompose?.(recipe);
  };
  const message = (text: string, busy = false) => {
    host.dataset.busy = String(busy);
    host.setAttribute('aria-busy', String(busy));
    el('status').textContent = text;
    el('status').classList.toggle('fx-error', !busy && !!text);
    const ready = report && !busy && !el('results').hidden && editableFixed(report);
    editMix.disabled = !ready;
    explain.textContent = ready
      ? 'Edit the full unfiltered recording with the selected reference. Filters and crop stay in Fixed.'
      : 'Editing requires 120 s of Reference EEG with natural breathing, movement and both infra-slow settings on, and mains off.';
  };
  const showSetup = (setup: boolean) => {
    el('setup').hidden = !setup || !!building;
    el('back').hidden = !identity;
    el('cancel').hidden = !building;
    el('edit').hidden = el('info').hidden = el('controls').hidden = setup;
    el('results').hidden = setup || !report;
  };

  function dispatch() {
    if (inFlight || !queued || !current) return;
    inFlight = true;
    current.postMessage({ action: 'measure', id: serial, spec: queued } satisfies FixedCommand);
    queued = undefined;
  }

  // Collapse rapid edits. Only one measurement, including its async digests,
  // can run at once. Reject a reply if its controls have since changed.
  function measure(defer = false) {
    if (!identity) return;
    clearTimeout(timer);
    serial++;
    queued = report = undefined;
    view.clear();
    el('verified').hidden = true;
    el('export-status').textContent = '';
    try {
      const spec = readSpec(identity);
      message('Measuring the same recording…', true);
      const ready = () => { queued = spec; dispatch(); };
      if (defer) timer = setTimeout(ready, 180); // @lit-ok debounce number input
      else ready();
    } catch (error) {
      message((error as Error).message);
    }
  }

  function stopBuild(reason: string) {
    building?.terminate();
    building = undefined;
    showSetup(true);
    message(reason);
  }

  function failed(worker: Worker, text: string) {
    if (worker === building) return stopBuild(text);
    if (worker !== current) return;
    worker.terminate();
    current = identity = queued = report = undefined;
    delete host.dataset.recordId;
    inFlight = false;
    view.clear();
    showSetup(true);
    message(text + ' Generate the recording again.');
  }

  function fileName() {
    const { spec, interval } = report!;
    const digest = identity!.rawSha256.slice(0, 12); // @lit-ok digest prefix
    return ['eeg', digest, spec.channel, spec.reference, spec.highpassA ?? 'dc',
      spec.highpassB ?? 'dc', interval.start, interval.end].join('-');
  }

  function receive(worker: Worker, reply: FixedReply) {
    if (worker === building) {
      if (reply.type === 'error') return stopBuild(reply.message);
      if (reply.type !== 'record' && reply.type !== 'measurement') return;
      current?.terminate();
      current = worker;
      building = undefined;
      identity = reply.type === 'record' ? reply.identity : reply.report.recording;
      report = undefined;
      inFlight = false;
      host.dataset.generations = String(++generations);
      host.dataset.recordId = identity.rawSha256;
      describeRecord(identity);
      showSetup(false);
      if (reply.type === 'measurement') {
        report = reply.report;
        const { spec } = report;
        initial({ ...identity.recipe, compose: identity.resolvedOptions, reference: spec.reference });
        input('start').valueAsNumber = spec.start / identity.fs;
        input('end').valueAsNumber = spec.end / identity.fs;
        input('hp-a').valueAsNumber = spec.highpassA ?? 0;
        input('hp-b').valueAsNumber = spec.highpassB ?? 0;
        select('channel').value = spec.channel;
        el('verified').hidden = false;
        el('export-status').textContent = '';
        view.display(reply.data, report);
        message('');
      } else measure();
      return;
    }
    if (current !== worker || reply.type === 'record') return;
    if (reply.type === 'download' || (reply.type === 'error' && reply.action === 'download')) {
      if (reply.id !== serial || !report) return;
      if (reply.type === 'error') el('export-status').textContent = reply.message;
      else {
        download(fileName() + '.' + reply.format, reply.blob);
        el('export-status').textContent = 'Download prepared.';
      }
      return;
    }
    inFlight = false;
    if (reply.id !== serial) return dispatch();
    if (reply.type === 'error') return message(reply.message);
    report = reply.report;
    view.display(reply.data, report);
    message('');
  }

  function generate(file?: File) {
    if (building) return;
    try {
      const command: FixedCommand = file
        ? { action: 'replay', file, id: ++serial }
        : { action: 'generate', recipe: recipeFromForm() };
      if (!globalThis.crypto?.subtle) throw new Error('Use HTTPS or localhost to create a recording with checksums.');
      const worker = new Worker(new URL('./signal-worker.ts', import.meta.url), { type: 'module', name: 'fixed' });
      building = worker;
      showSetup(true);
      message('Generating one continuous recording and checking its samples…', true);
      worker.onmessage = ({ data }: MessageEvent<FixedReply>) => receive(worker, data);
      worker.onerror = event => {
        event.preventDefault();
        failed(worker, event.message || 'Could not load the recording worker.');
      };
      worker.onmessageerror = () => failed(worker, 'Could not read the worker reply.');
      worker.postMessage(command);
    } catch (error) {
      stopBuild((error as Error).message);
    }
  }
  el('setup').addEventListener('submit', e => {
    e.preventDefault();
    generate();
  });
  el('replay').addEventListener('click', () => input('file').click());
  input('file').addEventListener('change', () => {
    const file = input('file').files?.[0];
    input('file').value = '';
    if (file) generate(file);
  });
  el('cancel').addEventListener('click', () => stopBuild(''));
  el('edit').addEventListener('click', () => {
    clearTimeout(timer);
    serial++;
    queued = undefined;
    showSetup(true);
    message('');
  });
  el('back').addEventListener('click', () => {
    showSetup(false);
    measure();
  });
  for (const name of ['csv', 'raw'] as const) {
    el(name).addEventListener('click', () => {
      if (!report) return;
      el('export-status').textContent = 'Preparing download…';
      current!.postMessage({ action: 'download', id: serial, format: name === 'csv' ? 'csv' : 'f64' } satisfies FixedCommand);
    });
  }
  el('json').addEventListener('click', () => {
    if (report) download(fileName() + '.json', new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
  });

  choices('window', enumValue('display_window_options'), 15); // @lit-ok opening trace seconds
  choices('scale', enumValue('display_sensitivity_options'), scalarValue('display_sensitivity'));
  choices('channel', CHANNELS, 'Fz');
  for (const [key, label] of Object.entries(REFERENCE_LABEL)) select('reference').add(new Option(label, key));
  const range = uiDomain('filter_ui_range');
  input('hp-a').max = input('hp-b').max = String(range.hi);
  el('method').textContent = `0 bypasses the high-pass. Range ${range.lo}–${range.hi} Hz · Zero-phase Butterworth, order ` +
    scalarValue('filter_order') + ' per pass · Both filters run before cropping.';
  el('controls').addEventListener('change', () => measure());
  el('controls').addEventListener('input', e => { if (e.target instanceof HTMLInputElement) measure(true); });
  el('reset').addEventListener('click', () => {
    input('hp-a').value = input('hp-a').defaultValue;
    input('hp-b').value = input('hp-b').defaultValue;
    input('start').value = '0';
    input('end').value = String(identity!.durationS);
    select('channel').value = 'Fz';
    select('reference').value = 'linked-mastoid';
    measure();
  });

  return () => {
    if (!initialized) {
      initial({ ...readLive(), durationS: Number(select('duration').value) });
      initialized = true;
    }
    view.redraw();
  };
}
