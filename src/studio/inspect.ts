/** @lit-ok-file: Display geometry, labels, precision and navigation increments.
 * Synthesis belongs to the mixer worker. The trace, map and spectral estimates
 * all come from the same referenced samples. */
import './inspect.css';
import '../mixer/map.css';
import { CHANNELS } from '../core/generators/projection.ts';
import { rms } from '../core/generators/infraslow.ts';
import { enumValue, scalarValue } from '../core/registry.ts';
import { REFERENCE_LABEL } from '../analysis/referencing.ts';
import { drawTrace } from '../render/trace.ts';
import { mountMap } from '../mixer/map.ts';
import { drawMixerSpectrum } from '../mixer/scope.ts';
import type { Command, MixResult, Reply } from '../mixer/engine.ts';
import { audible, DURATIONS, FS, isArtifact, LEAD, NAMES, samplesOf, TRACKS,
  type Recipe, type Signals, type SourceId } from '../mixer/model.ts';

const views = ['mix', 'source', 'original'] as const;
type View = typeof views[number];
const names = { mix: 'Mix', source: 'Source', original: 'Original' };
const stamp = (sample: number) => (sample / FS).toFixed(3) + ' s';
const microvolts = (x: number) => x.toFixed(2) + ' µV';

interface Event { sample: number; end: number; label: string; shade: boolean }

/** Include source clips and notes for navigation. Shading denotes added
 * transient artifacts in the mix, regardless of which lane is being inspected. */
function annotations(recipe: Recipe, result: MixResult): Event[] {
  const marks: Event[] = (result.markers ?? []).map(({ sample, label }) =>
    ({ sample, end: sample + 1, label: 'Marker · ' + label, shade: false }));
  for (const clip of recipe.timeline?.clips ?? []) {
    if (isArtifact(clip.track) && clip.track !== 'ecg') continue;
    if (!audible(recipe, clip.track)) continue;
    marks.push({ sample: clip.start, end: clip.end, label: NAMES[clip.track] + ' clip', shade: false });
  }
  for (const { id, spans } of result.annotations) {
    for (const { start, end } of spans) marks.push({
      sample: start, end, label: id === 'ecg' ? 'ECG · R peak' : NAMES[id], shade: true,
    });
  }
  if (audible(recipe, 'spindles')) {
    for (const time of result.starts) {
      const sample = Math.round(time * FS);
      if (sample >= 0 && sample < samplesOf(recipe)) marks.push({ sample, end: sample + 1, label: 'Spindle onset', shade: false });
    }
  }
  return marks.sort((a, b) => a.sample - b.sample);
}

const layout = `
  <div class="in-bar">
    <div class="in-views" role="group" aria-label="Displayed signal">
      ${views.map(key => `<button id="inspect-${key}" aria-pressed="${key === 'mix'}">${names[key]}</button>`).join('')}
    </div>
    <label>Source <select id="inspect-track"></select></label>
    <label>Lead <select id="inspect-lead"></select></label>
    <label>Window <select id="inspect-window"></select></label>
    <label>Scale <select id="inspect-scale"></select></label>
  </div>
  <div class="in-row in-note">
    <span id="inspect-status" role="status"></span>
    <button id="inspect-retry" hidden>Retry</button>
    <span id="inspect-info"></span>
  </div>
  <div id="inspect-plots">
    <div class="in-paper">
      <div class="in-row in-head">
        <h2 id="inspect-title">Scalp voltage</h2>
        <span id="inspect-read"></span>
      </div>
      <div class="in-wave">
        <canvas id="inspect-trace" role="slider" tabindex="0" aria-label="Inspect a voltage sample"
          title="Click a lead to inspect it. Arrow keys change the lead and sample."></canvas>
        <div id="inspect-cursor"></div>
      </div>
      <div class="in-row in-nav">
        <button id="inspect-back" aria-label="Previous window">←</button>
        <input id="inspect-scrub" type="range" aria-label="Window start" min="0" step="1" value="0">
        <button id="inspect-next" aria-label="Next window">→</button>
        <span id="inspect-time"></span>
      </div>
      <div class="in-row in-events">
        <select id="inspect-event" aria-label="Jump to a marker, clip or injection"></select>
        <label><input id="inspect-shade" type="checkbox" checked> Shade artifact events</label>
      </div>
      <p id="inspect-at" hidden></p>
      <p>Click a trace to select a lead and sample. Use ← and → for samples, Shift for seconds, ↑ and ↓ for leads. Negative voltage points up.</p>
    </div>
    <aside class="in-paper">
      <div class="in-row in-head">
        <h2>Measurements</h2>
        <select id="inspect-interval" aria-label="Map, spectral and RMS interval">
          <option value="window">Visible window</option><option value="full">Entire recording</option>
        </select>
      </div>
      <div class="in-row in-detail"><strong id="inspect-field"></strong><label><input id="inspect-lock" type="checkbox"> Lock scale</label></div>
      <div id="inspect-map"></div>
      <table aria-label="Lead voltages and root mean square measurements">
        <thead><tr><th id="inspect-channel"></th><th>Sample</th><th>RMS</th></tr></thead>
        <tbody>${views.map(view => `<tr id="inspect-row-${view}"><th>${names[view]}</th>
          <td id="inspect-value-${view}"></td><td id="inspect-rms-${view}"></td></tr>`).join('')}</tbody>
      </table>
      <div class="in-row in-detail"><strong>Welch spectrum</strong><span>dB re 1 µV²/Hz</span></div>
      <canvas id="inspect-spectrum" role="img"></canvas>
      <p id="inspect-peak"></p>
    </aside>
  </div>
  <details><summary>What the views show</summary>
    <p>Mix uses all audible tracks. Source shows the selected track after gain and timeline edits, even when muted. Original is the unedited Reference recording. All three share the same electrode reference. The spectrum overlays these signals and draws the selected one last. Coincident traces can overlap.</p>
    <p>The map interpolates RMS between electrodes. Its scale follows the largest electrode value unless locked. The spectrum uses 4 s Hann windows with 50% overlap. A peak is the strongest nonzero frequency bin in the displayed band.</p>
    <p>Jump to annotations, source clips or added artifact events in the mix. Selecting Spindles also lists its onsets. Continuous artifacts without discrete events appear in the source list. Red shading shows injection intervals in the mix even when viewing the original or a different source.</p>
  </details>`;

export function mountInspect(host: HTMLElement) {
  host.innerHTML = layout;
  const get = <T extends HTMLElement = HTMLElement>(key: string) => host.querySelector<T>('#inspect-' + key)!;
  const button = (key: string) => get<HTMLButtonElement>(key);
  const select = (key: string) => get<HTMLSelectElement>(key);
  const input = (key: string) => get<HTMLInputElement>(key);
  const say = (key: string, message: string) => { get(key).textContent = message; };
  const trace = get<HTMLCanvasElement>('trace'), spectrum = get<HTMLCanvasElement>('spectrum');
  const windowS = select('window'), scale = select('scale'), rail = input('scrub');
  const jump = select('event'), shade = input('shade'), lock = input('lock');
  const track = select('track');
  for (const id of TRACKS) track.add(new Option(NAMES[id], id));
  CHANNELS.forEach((lead, c) => select('lead').add(new Option(lead, String(c))));
  for (const s of new Set([...enumValue('display_window_options').map(Number), ...DURATIONS])) {
    windowS.add(new Option(s + ' s', String(s)));
  }
  for (const v of enumValue('display_sensitivity_options')) scale.add(new Option(v + ' µV/mm', String(v)));
  windowS.value = '5';
  scale.value = '20';
  let recipe: Recipe | undefined;
  let data: MixResult | undefined;
  let active = false, revision = 0;
  let worker: Worker | undefined;
  let marks: Event[] = [];
  let lead = 0, start = 0, offset = Math.floor(Number(windowS.value) * FS / 2);
  let view: View = 'mix';
  let bound: number | undefined;
  let peak = 0;
  const count = () => FS * Number(windowS.value);
  const total = () => data?.mix[0]?.length ?? 0;
  const map = mountMap(get('map'), pickLead);
  // Keep mixer shortcuts and selectors scoped to their original map.
  for (const node of get('map').querySelectorAll<HTMLButtonElement>('[data-lead]')) {
    node.dataset.inspectLead = node.dataset.lead!;
    delete node.dataset.lead;
  }

  function pickLead(c: number) {
    lead = Math.max(0, Math.min(CHANNELS.length - 1, c));
    select('lead').value = String(lead);
    draw();
  }

  function read(index: number) {
    if (!data) return;
    offset = Math.min(count() - 1, Math.max(0, index));
    const sample = start + offset;
    const text = CHANNELS[lead] + ' · ' + stamp(sample) + ' · ' + microvolts(data[view][lead]![sample]!);
    say('read', text);
    trace.setAttribute('aria-valuenow', String(sample));
    trace.setAttribute('aria-valuetext', text);
    const at = marks.filter(m => sample >= m.sample && sample < m.end);
    get('at').hidden = !at.length;
    say('at', at.map(mark => mark.label).join(' · '));
    const x = (offset + 0.5) / count();
    get('cursor').style.left = `calc(var(--chart-margin-left) + (100% - var(--chart-margin-left) - var(--chart-margin-right)) * ${x})`;
    for (const key of views) say('value-' + key, microvolts(data[key][lead]![sample]!));
  }

  function drawWave() {
    if (!active || !data || !trace.clientWidth) return;
    drawTrace(trace, {
      channels: data[view], labels: CHANNELS, fs: FS, highlight: lead,
      tOffsetS: start / FS, windowS: count() / FS,
      sensitivityUvPerMm: Number(scale.value), pxPerMm: scalarValue('display_px_per_mm'),
      events: shade.checked ? marks.filter(m => m.shade).map(m => ({
        type: 'artifact', onset: m.sample / FS, duration: (m.end - m.sample) / FS,
      })) : [],
    });
    trace.setAttribute('aria-valuemin', String(start));
    trace.setAttribute('aria-valuemax', String(start + count() - 1));
    read(offset);
  }

  function draw() {
    if (!active || !data || !trace.clientWidth || !spectrum.clientWidth) return;
    const max = total() - count();
    start = Math.max(0, Math.min(max, start));
    rail.max = String(max);
    rail.value = String(start);
    rail.disabled = max === 0;
    button('back').disabled = start === 0;
    button('next').disabled = start === max;
    const interval = (start / FS).toFixed(2) + '–' + ((start + count()) / FS).toFixed(2) + ' s';
    say('time', interval);
    rail.setAttribute('aria-valuetext', interval);
    const visible = select('interval').value === 'window';
    const crop = (signals: Signals) => signals.map(row => row.subarray(start, start + count()));
    const measured = visible ? { ...data, mix: crop(data.mix), source: crop(data.source), original: crop(data.original) } : data;
    const label = view === 'source' ? NAMES[track.value as SourceId] : names[view];
    say('title', label + ' · 19 leads');
    say('field', label + ' RMS · ' + (visible ? count() : total()) / FS + ' s');
    say('channel', CHANNELS[lead]!);
    for (const key of views) {
      button(key).setAttribute('aria-pressed', String(key === view));
      get('row-' + key).classList.toggle('in-active', key === view);
      say('rms-' + key, microvolts(rms(measured[key][lead]!)));
    }
    drawWave();
    peak = Math.max(...measured[view].map(rms));
    lock.disabled = !peak && !lock.checked;
    map.update(measured[view], lead, bound);
    const psd = drawMixerSpectrum(spectrum, measured, lead, view);
    const maxHz = Number(spectrum.dataset.maxHz);
    let k = 1;
    for (let i = 2; i < psd.freqs.length && psd.freqs[i]! <= maxHz; i++) {
      if (psd.power[i]! > psd.power[k]!) k = i;
    }
    say('peak', CHANNELS[lead] + ' · ' + label + (psd.power[k]! > 0 ? ' peak at ' + psd.freqs[k]!.toFixed(2) + ' Hz' : ' · No spectral power'));
  }
  function center(sample: number) {
    start = Math.max(0, Math.min(total() - count(), sample - Math.floor(count() / 2)));
    offset = sample - start;
    draw();
  }
  trace.onpointerdown = event => {
    if (!data) return;
    const box = trace.getBoundingClientRect();
    const style = getComputedStyle(trace);
    const left = parseFloat(style.getPropertyValue('--chart-margin-left'));
    const right = parseFloat(style.getPropertyValue('--chart-margin-right'));
    const height = trace.clientHeight - Math.max(26, Math.ceil(scalarValue('display_cal_pulse_amp') *
      scalarValue('display_px_per_mm') / Number(scale.value)) + 22);
    const y = event.clientY - box.top;
    if (y >= height) return;
    const x = event.clientX - box.left - left;
    if (x >= 0) read(Math.floor(count() * x / (box.width - left - right)));
    pickLead(Math.floor(y * CHANNELS.length / height));
  };
  trace.onkeydown = event => {
    if (!data) return;
    const step = event.shiftKey ? FS : 1;
    switch (event.key) {
      case 'ArrowLeft': read(offset - step); break;
      case 'ArrowRight': read(offset + step); break;
      case 'ArrowDown': pickLead(lead + 1); break;
      case 'ArrowUp': pickLead(lead - 1); break;
      case 'Home': read(0); break;
      case 'End': read(count() - 1); break;
      default: return;
    }
    event.preventDefault();
  };
  select('lead').onchange = () => pickLead(Number(select('lead').value));
  for (const key of views) button(key).onclick = () => { view = key; draw(); };
  scale.onchange = shade.onchange = drawWave;
  lock.onchange = () => { bound = lock.checked ? peak : undefined; draw(); };
  rail.oninput = () => { start = Number(rail.value); draw(); };
  windowS.onchange = () => center(start + offset);
  select('interval').onchange = draw;
  button('back').onclick = () => { start -= count(); draw(); };
  button('next').onclick = () => { start += count(); draw(); };
  jump.onchange = () => {
    if (jump.value) center(Number(jump.value));
    jump.value = '';
  };

  function stop() {
    worker?.terminate();
    worker = undefined;
    data = undefined;
    revision++;
  }
  function busy(pending: boolean) {
    host.setAttribute('aria-busy', String(pending));
    get('plots').inert = pending;
    get('plots').hidden = !data;
    button('retry').hidden = pending || !!data;
  }
  function failed(message: string) {
    stop();
    busy(false);
    say('status', message);
  }
  function submit() {
    if (!active || !recipe) return;
    data = undefined;
    busy(true);
    say('status', 'Rendering the current mix…');
    try {
      if (!worker) {
        const current = new Worker(new URL('../ui/signal-worker.ts', import.meta.url), { name: 'mixer', type: 'module' });
        worker = current;
        current.onerror = current.onmessageerror = () => {
          if (worker === current) failed('Could not render the recording.');
        };
        current.onmessage = ({ data: reply }: MessageEvent<Reply>) => {
          if (!active || !recipe || worker !== current || reply.revision !== revision) return;
          if ('error' in reply) return failed(reply.error);
          data = reply.result;
          marks = annotations(recipe, data);
          jump.replaceChildren(new Option(marks.length ? `Jump to event (${marks.length})` : 'No discrete events', ''));
          for (const { sample, label } of marks) jump.add(new Option(stamp(sample) + ' · ' + label, String(sample)));
          jump.disabled = marks.length === 0;
          shade.disabled = !marks.some(m => m.shade);
          const selected = track.value as SourceId;
          say('status', NAMES[selected] + (audible(recipe, selected) ? ' · Included in mix' : ' · Preview only'));
          busy(false);
          draw();
        };
      }
      worker.postMessage({ revision: ++revision, recipe, selected: track.value as SourceId } satisfies Command);
    } catch {
      failed('Could not start the recording worker.');
    }
  }
  button('retry').onclick = submit;
  track.onchange = () => { view = 'source'; submit(); };
  const resize = new ResizeObserver(draw);
  resize.observe(trace);
  resize.observe(spectrum);
  return {
    visible(enabled: boolean, next: Recipe) {
      active = enabled;
      if (!enabled) {
        stop();
        return;
      }
      const changed = !recipe || JSON.stringify(recipe) !== JSON.stringify(next);
      if (!changed && data) return draw();
      if (changed) {
        const n = samplesOf(next);
        if (!recipe || next.state !== recipe.state) track.value = LEAD[next.state];
        if (!recipe || n !== samplesOf(recipe)) {
          start = 0;
          if (count() > n) windowS.value = String(n / FS);
          offset = Math.floor(count() / 2);
        }
        for (const option of windowS.options) option.hidden = option.disabled = Number(option.value) * FS > n;
        for (const option of track.options) {
          const id = option.value as SourceId;
          option.text = NAMES[id] + (audible(next, id) ? '' : ' · Off');
        }
        recipe = structuredClone(next);
        say('info', [REFERENCE_LABEL[next.reference], n / FS + ' s', FS + ' Hz', 'Unfiltered'].join(' · '));
      }
      submit();
    },
  };
}
