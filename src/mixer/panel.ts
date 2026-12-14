import './panel.css';
import './map.css';
import { REFERENCE_LABEL, type ReferenceMode } from '../analysis/referencing.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { rms } from '../core/generators/infraslow.ts';
import { STATE_IDS, STATE_LABELS, type StateId } from '../core/types/state.ts';
import { MAX_SEED } from '../core/validation.ts';
import type { Command, MixResult, Reply } from './engine.ts';
import { mountMap } from './map.ts';
import { mountTimeline } from './timeline.ts';
import { mountScope } from './scope.ts';
import { HELP, options } from './artifacts/catalog.ts';
import { eventCsv } from './artifacts/events.ts';
import { ARTIFACTS, TRACKS, isArtifact, audible, DIALS, FS, GAIN_STEP, IDS, LEAD, MAX_GAIN, durationOf, NAMES, parseRecipe, preset,
  type Recipe, type SourceId, type Signals } from './model.ts';

const NOTES: Record<SourceId, string> = {
  ...HELP,
  alpha: 'Bandwidth shapes the sharp resonance. Burstiness adds contrast to the natural envelope.',
  beta: 'Positive emphasis shifts power toward frontal leads. Negative values favor posterior leads.',
  theta: 'Raise frontal emphasis to move power forward while keeping overall energy fixed.',
  delta: 'Positive delay sends the wave front to back. Negative delay reverses the direction.',
  spindles: 'Auto follows the original onsets. Set a density to place a new train of bursts.',
  events: 'This fader scales the original K-complexes in N2 or slow waves in N3.',
  background: 'Shape edits keep overall RMS fixed. Offset changes power. In N3, the fast knee stays fixed.',
  infra: 'Mute and frequency affect voltage only. Depth modulates the background and rhythms independently.',
  connectivity: 'Adds a pair of projected sources. Synchrony controls phase jitter. Coupling sets the shared amplitude fraction.',
  recording: 'The Reference recording includes respiratory movement and sensor noise. Mute both here.',
};

function download(name: string, type: string, text: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000); // @lit-ok download grace period in ms
}

function csv(data: Signals) {
  const lines = [['sample', 'time_s', ...CHANNELS.map(label => label + '_uV')].join(',')];
  for (let i = 0; i < data[0]!.length; i++) lines.push([i, i / FS, ...data.map(row => row[i]!)].join(','));
  return lines.join('\n') + '\n';
}

function strip(id: SourceId) {
  const name = NAMES[id];
  return `<div class="mx-strip" id="mx-row-${id}">
    <button class="mx-pick" id="mx-pick-${id}" aria-label="Edit ${name}" aria-controls="mx-detail">${name}</button>
    <button id="mx-mute-${id}" aria-label="Mute ${name}" title="Mute ${name}">M</button>
    <button id="mx-solo-${id}" aria-label="Solo ${name}" title="Solo ${name}">S</button>
    <button id="mx-reset-${id}" aria-label="Reset ${name}" title="Reset ${name}">↺</button>
    <input type="range" min="0" max="${MAX_GAIN}" step="${GAIN_STEP}" id="mx-gain-${id}" aria-label="${name} gain">
    <output for="mx-gain-${id}" id="mx-value-${id}"></output>
  </div>`;
}

export function mountMixer(host: HTMLElement, changed: (recipe: Recipe) => void) {
  host.innerHTML = `
    <div class="mx-bar mx-line">
      <div class="mx-line mx-recipe">
        <label>State preset<select id="mx-state" title="Loading a state restores its source settings"></select></label>
        <label>Seed<input type="text" id="mx-seed" inputmode="numeric" autocomplete="off"></label>
        <button id="mx-roll" title="New seed, same controls" aria-label="New seed">⚄</button>
        <label>Reference<select id="mx-reference"></select></label>
      </div>
      <div class="mx-line mx-actions">
        <button id="mx-reset">Reset mix</button>
        <button id="mx-open">Open preset</button>
        <input id="mx-file" type="file" accept=".json,application/json" hidden>
        <button id="mx-save">Save preset</button>
        <button id="mx-csv" disabled>Mix CSV ↓</button>
        <button id="mx-process" title="Compare this mix in the processing lab">Process mix →</button>
      </div>
    </div>
    <div class="mx-line mx-notice">
      <span id="mx-status" role="status"></span>
      <span id="mx-duration"></span>
    </div>
    <details id="mx-arrange">
      <summary>Timeline <span id="mx-clip-count"></span></summary>
      <div id="mx-editor"></div>
    </details>
    <div class="mx-grid">
      <div class="mx-console">
        <div class="mx-banks mx-seg" role="group" aria-label="Mixer controls">
          <button id="mx-neural" aria-controls="mx-neural-tracks">Sources</button>
          <button id="mx-artifacts" aria-controls="mx-artifact-tracks">Artifacts <span id="mx-count"></span></button>
        </div>
        <div class="mx-line mx-switches">
          <button id="mx-clear">Clear solos</button>
          <button id="mx-bypass" title="Temporarily exclude added artifacts, including their solo switches">Bypass artifacts</button>
        </div>
        <div id="mx-neural-tracks">
        ${IDS.filter(id => id !== 'recording').map(strip).join('')}
        <h3>Recording layer</h3>
        ${strip('recording')}
        <p>Choose a source to edit it. <b>M</b> mutes and <b>S</b> solos. Unmute to add a source.</p>
        </div>
        <div id="mx-artifact-tracks" hidden>
          <div class="mx-line mx-seed-row">
            <label for="mx-artifact-seed">Artifact seed</label>
            <input type="text" inputmode="numeric" autocomplete="off" id="mx-artifact-seed">
            <button id="mx-artifact-roll" aria-label="Shuffle artifacts" title="New artifact seed, same EEG and heartbeat">⚄</button>
          </div>
          ${ARTIFACTS.map(strip).join('')}
          <p>Choose an artifact to preview it. Click <b>M</b> to add it or <b>S</b> to isolate it.</p>
          <div class="mx-line mx-artifact-actions">
            <button id="mx-reset-artifacts">Reset artifacts</button>
            <button id="mx-events-csv" title="Active artifact spans, automation and markers before referencing" disabled>Events CSV ↓</button>
          </div>
        </div>
      </div>
      <div class="mx-screen" id="mx-scope"></div>
      <div class="mx-detail" id="mx-detail">
        <div class="mx-line mx-title"><h2 id="mx-name"></h2><button id="mx-enable"></button></div>
        <div id="mx-dials"></div>
        <div id="mx-bursts" hidden><button id="mx-next"></button></div>
        <p id="mx-note"></p>
        <div id="mx-field-note" hidden></div>
        <div class="mx-line mx-map-label"><h3>Scalp RMS</h3><span id="mx-at"></span></div>
        <div class="mx-line mx-map-options">
          <select id="mx-field" aria-label="Scalp map signal">
            <option value="source">Source</option><option value="mix">Mix</option><option value="original">Original</option>
          </select>
          <label><input type="checkbox" id="mx-lock"> Lock scale</label>
        </div>
        <div id="mx-map"></div>
        <p>Select an electrode to inspect it. Source shows the selected signal after gain and before mute or solo.</p>
      </div>
    </div>
    <details class="mx-help"><summary>How the mixer works</summary>
      <p>Each state loads a 30 s Reference recording. Changing state resets the faders. Changing the seed keeps your edits and draws a new recording. Reset mix restores the original for this seed.</p>
      <p>The Mix trace and CSV use all audible sources with the chosen reference, without display filtering. Original uses the same reference. All 19 leads are exported in µV. Save preset keeps the source settings, state, seed and reference for replay.</p>
      <p>Artifact levels describe raw electrodes at unity gain. Electrode faults occur before referencing. A mastoid fault can spread to many scalp leads or disappear with a different reference. Use Source to inspect the selected track even if it is muted.</p>
      <p>Shuffle the artifact seed to change the added signals while keeping the EEG fixed. ECG pickup follows the recording heartbeat. Bypass artifacts temporarily excludes all eight additions and their solo switches. The separate Recording fader still controls the original sensor noise and breathing movement.</p>
      <p>Events CSV lists pre-reference intervals for active artifacts, with the final sample excluded. ECG has a continuous row and one-sample R markers. The event strip follows the selected artifact. Choose a marker to jump to it.</p>
      <p>Scalp shading interpolates the recording's electrode RMS. Lock scale holds the current maximum for comparisons. Darkest blue includes stronger values. Use the numeric readout for comparisons. Short epochs can contain no spindles and can show only part of an infra-slow cycle. The frequency control adds a tone in place of the broadband infra-slow voltage. Set modulation depth to zero to remove the separate gain modulation.</p>
      <p>These controls are for synthetic experiments. Their ranges and added sources are illustrative. Connectivity settings describe the injected pair, and the measured scalp signals also reflect projection and referencing.</p>
    </details>`;
  const el = <T extends HTMLElement = HTMLElement>(key: string) => host.querySelector<T>('#mx-' + key)!;
  const button = (id: string) => el<HTMLButtonElement>(id);
  const input = (id: string) => el<HTMLInputElement>(id);
  const state = el<HTMLSelectElement>('state'), reference = el<HTMLSelectElement>('reference');
  for (const key of STATE_IDS) state.add(new Option(STATE_LABELS[key], key));
  for (const [key, label] of Object.entries(REFERENCE_LABEL)) reference.add(new Option(label, key));

  let recipe: Recipe;
  let selected: SourceId;
  let neural: SourceId, insert: SourceId = 'blink';
  let savedLead = CHANNELS.indexOf('O1');
  let lead = CHANNELS.indexOf('O1');
  let result: MixResult | undefined, worker: Worker | undefined;
  let revision = 0, pending = false, visible = false, burst = 0;
  const scope = mountScope(el('scope'));
  const map = mountMap(el('map'), channel => { lead = channel; paint(); });

  const editor = mountTimeline(el('editor'), next => {
    recipe = structuredClone(next);
    refresh();
  }, pick, time => scope.seek(time));
  const field = el<HTMLSelectElement>('field');
  const lock = input('lock');
  let limit: number | undefined;
  function mapped(data: MixResult) {
    return data[field.value as 'mix'|'source'|'original'];
  }
  field.onchange = paint;
  lock.onchange = () => {
    limit = lock.checked && result ? Math.max(...mapped(result).map(rms)) : undefined;
    paint();
  };
  function status(message: string, error = false) {
    el('status').textContent = message;
    el('status').classList.toggle('mx-error', error);
  }
  function paint() {
    if (!visible || !result) return;
    scope.show(result, lead);
    const signals = mapped(result);
    lock.disabled = !lock.checked && signals.every(row => !row.some(Boolean));
    map.update(signals, lead, limit);
    el('at').textContent = `${CHANNELS[lead]} · ${rms(signals[lead]!).toFixed(2)} µV`;
  }
  function busy(value: boolean) {
    host.setAttribute('aria-busy', String(value));
    button('csv').disabled = value || !result;
    button('next').disabled = value || !result;
    button('events-csv').disabled = value || !result || (!result.added.length && !recipe.timeline?.markers.length && !recipe.timeline?.clips.some(c => audible(recipe, c.track)));
  }
  function fail(msg: string) {
    worker?.terminate();
    worker = undefined;
    pending = false;
    result = undefined;
    busy(false);
    scope.pause();
    host.classList.add('mx-empty');
    status(msg, true);
  }
  function submit() {
    if (pending || !visible) return;
    try {
      if (!worker) {
        worker = new Worker(new URL('../ui/signal-worker.ts', import.meta.url), { type: 'module', name: 'mixer' });
        const current = worker;
        const onFailure = () => { if (worker === current) fail('Mixer worker unavailable. Reset mix to retry.'); };
        worker.onerror = onFailure;
        worker.onmessageerror = onFailure;
        worker.onmessage = ({ data }: MessageEvent<Reply>) => {
          if (worker !== current) return;
          pending = false;
          if (revision !== data.revision) return submit();
          if ('error' in data) return fail(data.error);
          result = data.result;
          host.classList.remove('mx-empty');
          busy(false);
          const selectedInsert = result.artifact;
          const count = selectedInsert ? selectedInsert.spans.length : result.starts.length;
          if (selectedInsert) {
            el('bursts').hidden = !count;
            button('next').textContent = `Next ${selected === 'ecg' ? 'R peak' : 'event'} → (${count} in ${durationOf(recipe)} s)`;
          } else {
            button('next').textContent = count ? `Next spindle → (${count} in ${durationOf(recipe)} s)` : 'No spindles · Add a train';
          }
          const muted = !audible(recipe, selected);
          const mutedAll = !TRACKS.some(id => audible(recipe, id));
          const silent = result.source.every(row => !row.some(Boolean));
          const hint = mutedAll ? 'All sources silent' : muted ? 'Previewing outside the mix' :
            silent ? 'No visible signal' : 'In mix';
          const mode = recipe.bypass ? 'Artifacts bypassed' : result.neutral ? 'Original mix' : 'Edited mix';
          status(`${mode}  ·  ${NAMES[selected]}  ·  ${hint}`);
          paint();
        };
      }
      pending = true;
      worker.postMessage({ revision, recipe, selected } satisfies Command);
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Mixer unavailable.');
    }
  }

  function refresh() {
    changed(structuredClone(recipe));
    editor.show(recipe, selected);
    const t = recipe.timeline;
    el('clip-count').textContent = t ? ` · ${t.clips.length} clips · ${t.markers.length} markers` : ' · Schedule clips, ramps and markers';
    el('duration').textContent = `Reference · ${FS} Hz · ${durationOf(recipe)} s · Synthetic edits`;
    const solos = TRACKS.some(id => recipe.strips[id].solo);
    const added = ARTIFACTS.filter(id => !recipe.strips[id].mute && recipe.strips[id].gain > 0);
    el('count').textContent = String(added.length);
    button('bypass').setAttribute('aria-pressed', String(recipe.bypass));
    button('bypass').textContent = recipe.bypass ? 'Resume artifacts' : 'Bypass artifacts';
    input('artifact-seed').value = String(recipe.artifactSeed);
    button('clear').disabled = !solos;
    for (const id of TRACKS) {
      const row = recipe.strips[id];
      el('row-' + id).hidden = id === 'events' && recipe.state !== 'n2' && recipe.state !== 'n3';
      el('row-' + id).classList.toggle('mx-picked', selected === id);
      el('row-' + id).classList.toggle('mx-excluded', !audible(recipe, id));
      button('pick-' + id).setAttribute('aria-pressed', String(selected === id));
      button('mute-' + id).setAttribute('aria-pressed', String(row.mute));
      button('solo-' + id).setAttribute('aria-pressed', String(row.solo));
      input('gain-' + id).value = String(row.gain);
      el('value-' + id).textContent = row.gain.toFixed(2) + '×';
    }
    const strip = recipe.strips[selected];
    const artifact = isArtifact(selected);
    const joining = (recipe.bypass ? IDS : TRACKS).some(id => recipe.strips[id].solo);
    button('enable').textContent = strip.mute ? (artifact ? 'Add to mix' : 'Unmute') :
      joining && !strip.solo ? 'Join solo' : 'Mute';
    const mastoid = (strip.params.lead ?? -1) >= CHANNELS.length;
    const hidden = mastoid && !['linked-mastoid', 'contralateral'].includes(recipe.reference);
    const warning = el('field-note');
    warning.hidden = !artifact;
    warning.textContent = recipe.bypass && artifact ? 'Bypass is on. Resume artifacts to include these settings in the mix.' :
      hidden ? 'This reference excludes the selected mastoid. Try linked or contralateral mastoid.' :
      'Levels apply before gain and referencing.';
    for (const [key, , unit] of DIALS[selected]) {
      const v = strip.params[key]!;
      const control = el<HTMLInputElement | HTMLSelectElement>('dial-' + key);
      control.value = String(v);
      if (control instanceof HTMLSelectElement) continue;
      const shown = key === 'density' && !v ? 'Auto' : selected === 'infra' && key === 'hz' && !v
        ? 'Broadband' : `${Number(v.toFixed(2))} ${unit}`.trim();
      input('dial-' + key).setAttribute('aria-valuetext', shown);
      el('out-' + key).textContent = shown;
    }
    revision++;
    busy(true);
    if (!result) host.classList.add('mx-empty');
    status('Updating ' + NAMES[selected] + '…');
    submit();
  }
  function pick(id: SourceId) {
    const artifact = isArtifact(id);
    if (artifact) {
      if (!isArtifact(selected)) savedLead = lead;
      insert = id;
      if (id !== selected || recipe.strips[id].params.lead !== undefined) {
        const index = recipe.strips[id].params.lead;
        lead = index !== undefined && index < CHANNELS.length ? index :
          CHANNELS.indexOf(id === 'blink' ? 'Fp1' : id === 'saccade' ? 'F8' : id === 'emg' ? 'T3' : 'Fz');
      }
    } else {
      if (isArtifact(selected)) lead = savedLead;
      neural = id;
    }
    button('neural').setAttribute('aria-pressed', String(!artifact));
    button('artifacts').setAttribute('aria-pressed', String(artifact));
    el('neural-tracks').hidden = artifact;
    el('artifact-tracks').hidden = !artifact;
    selected = id;
    burst = 0;
    el('name').textContent = NAMES[id];
    el('note').textContent = NOTES[id];
    el('bursts').hidden = id !== 'spindles';
    el('dials').replaceChildren();
    for (const [key, label, , min, max, step] of DIALS[id]) {
      const dial = document.createElement('div');
      const choices = isArtifact(id) && options(id, key);
      if (choices) {
        dial.className = 'mx-line mx-select-row';
        dial.innerHTML = `<label for="mx-dial-${key}">${label}</label><select id="mx-dial-${key}"></select>`;
        const select = dial.querySelector('select')!;
        for (const [value, text] of choices) select.add(new Option(text, String(value)));
        select.onchange = () => {
          const value = Number(select.value);
          recipe.strips[id].params[key] = value;
          if (key === 'lead' && value < CHANNELS.length) lead = value;
          refresh();
        };
        el('dials').append(dial);
        continue;
      }
      dial.innerHTML = `<div class="mx-line"><label for="mx-dial-${key}">${label}</label>
        <output id="mx-out-${key}" for="mx-dial-${key}"></output></div>
        <input type="range" id="mx-dial-${key}" min="${min}" max="${max}" step="${step}">`;
      el('dials').append(dial);
      input('dial-' + key).oninput = e => {
        recipe.strips[id].params[key] = Number((e.target as HTMLInputElement).value);
        if (key === 'density' || key === 'rate') burst = 0;
        refresh();
      };
    }
    refresh();
  }
  function load(next: Recipe, track = LEAD[next.state]) {
    recipe = next;
    neural = LEAD[next.state];
    state.value = next.state;
    reference.value = next.reference;
    input('seed').value = String(next.seed);
    scope.seek(0);
    pick(track);
  }
  function toggle(id: SourceId, key: 'mute'|'solo') {
    const row = recipe.strips[id];
    row[key] = !row[key];
    if (row[key]) row[key === 'mute' ? 'solo' : 'mute'] = false;
    if (id === selected) refresh();
    else pick(id);
  }
  for (const id of TRACKS) {
    button('pick-' + id).onclick = () => pick(id);
    button('mute-' + id).onclick = () => toggle(id, 'mute');
    button('solo-' + id).onclick = () => toggle(id, 'solo');
    button('reset-' + id).onclick = () => {
      recipe.strips[id] = preset(recipe.state, recipe.seed, recipe.reference).strips[id];
      pick(id);
    };
    input('gain-' + id).oninput = e => {
      recipe.strips[id].gain = Number((e.target as HTMLInputElement).value);
      if (id === selected) refresh();
      else pick(id);
    };
  }
  button('enable').onclick = () => {
    const row = recipe.strips[selected];
    if (!row.solo && (recipe.bypass ? IDS : TRACKS).some(id => recipe.strips[id].solo) &&
        (!row.mute || isArtifact(selected))) toggle(selected, 'solo');
    else toggle(selected, 'mute');
  };
  button('clear').onclick = () => { for (const id of TRACKS) recipe.strips[id].solo = false; refresh(); };
  button('neural').onclick = () => pick(neural);
  button('artifacts').onclick = () => pick(insert);
  button('bypass').onclick = () => { recipe.bypass = !recipe.bypass; refresh(); };
  button('reset-artifacts').onclick = () => {
    const initial = preset(recipe.state, recipe.seed, recipe.reference);
    for (const id of ARTIFACTS) recipe.strips[id] = initial.strips[id];
    if (recipe.timeline) recipe.timeline.clips = recipe.timeline.clips.filter(c => !isArtifact(c.track));
    recipe.artifactSeed = initial.artifactSeed;
    recipe.bypass = false;
    pick(selected);
  };
  button('next').onclick = () => {
    if (!result) return;
    if (result.artifact) {
      const spans = result.artifact.spans;
      if (spans.length) scope.seek(spans[burst++ % spans.length]!.start / FS);
      return;
    }
    if (result.starts.length) return scope.seek(result.starts[burst++ % result.starts.length]!);
    recipe.strips.spindles.params.density = 4; // @lit-ok two events in the mixer window
    recipe.strips.spindles.mute = false;
    refresh();
  };
  state.onchange = () => load(preset(state.value as StateId, recipe.seed, recipe.reference));
  reference.onchange = () => { recipe.reference = reference.value as ReferenceMode; refresh(); };
  input('seed').onchange = () => {
    const str = input('seed').value.trim();
    if (!/^\d+$/.test(str) || Number(str) > MAX_SEED) {
      input('seed').value = String(recipe.seed);
      return status('Seed must be a whole number from 0 to ' + MAX_SEED + '. Kept the previous seed.', true);
    }
    load({ ...recipe, seed: Number(str) }, selected);
  };
  input('seed').onkeydown = event => { if (event.key === 'Enter') input('seed').blur(); };
  button('roll').onclick = () => load({ ...recipe, seed: crypto.getRandomValues(new Uint32Array(1))[0]! }, selected);
  input('artifact-seed').onchange = () => {
    const value = input('artifact-seed').value.trim();
    if (!/^\d+$/.test(value) || Number(value) > MAX_SEED) {
      input('artifact-seed').value = String(recipe.artifactSeed);
      return status('Use a whole artifact seed from 0 to ' + MAX_SEED + '.', true);
    }
    recipe.artifactSeed = Number(value);
    burst = 0;
    refresh();
  };
  input('artifact-seed').onkeydown = event => { if (event.key === 'Enter') input('artifact-seed').blur(); };
  button('artifact-roll').onclick = () => {
    recipe.artifactSeed = crypto.getRandomValues(new Uint32Array(1))[0]!;
    burst = 0;
    refresh();
  };
  button('events-csv').onclick = () => {
    if (result && !button('events-csv').disabled) download(
      `events-${recipe.state}-${recipe.seed}-${recipe.artifactSeed}.csv`, 'text/csv', eventCsv(recipe, result));
  };
  button('reset').onclick = () => load(preset(recipe.state, recipe.seed, recipe.reference));
  button('save').onclick = () => download(`mixer-${recipe.state}-${recipe.seed}.json`, 'application/json', JSON.stringify(recipe, null, 2));
  button('csv').onclick = () => {
    if (result && !button('csv').disabled) download(`mix-${recipe.state}-${recipe.seed}-${recipe.reference}.csv`, 'text/csv', csv(result.mix));
  };
  button('open').onclick = () => input('file').click();
  input('file').onchange = async () => {
    const file = input('file').files?.[0];
    input('file').value = '';
    if (!file) return;
    const old = revision;
    try {
      if (file.size > 262144) throw new Error('Preset file too large.'); // @lit-ok local JSON input limit in bytes
      const next = parseRecipe(JSON.parse(await file.text()));
      if (old === revision) {
        insert = ARTIFACTS.find(id => !next.strips[id].mute) ?? 'blink';
        load(next, next.strips[insert].mute ? LEAD[next.state] : insert);
      }
    } catch (e) {
      if (old === revision) status(e instanceof SyntaxError ? 'Invalid JSON preset.' :
        e instanceof Error ? e.message : 'Could not open preset.', true);
    }
  };
  return {
    snapshot(): Recipe | undefined { return recipe && structuredClone(recipe); },
    visible(enabled: boolean, active: Recipe) {
      visible = enabled;
      if (!enabled) {
        revision++;
        scope.pause();
        worker?.terminate();
        worker = undefined;
        pending = false;
      } else if (!recipe || JSON.stringify(recipe) !== JSON.stringify(active)) {
        const prior = recipe && recipe.state === active.state ? selected : LEAD[active.state];
        insert = ARTIFACTS.find(id => !active.strips[id].mute) ?? 'blink';
        result = undefined;
        load(structuredClone(active), prior);
      } else if (host.getAttribute('aria-busy') === 'true') submit();
      else paint();
    },
  };
}
