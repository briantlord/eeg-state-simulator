/** @lit-ok-file: Timeline editor geometry, UI defaults, display precision and keyboard increments.
 * Positions, durations and fades are always stored as sample counts in the recipe. */
import './timeline.css';
import {
  audible, canRetune, DIALS, durationOf, DURATIONS, FS, isArtifact, MAX_GAIN,
  minClipLength, NAMES, parseRecipe, samplesOf, SECONDS, timedEvent, TRACKS,
  type Clip, type Marker, type Recipe, type SourceId, type Timeline,
} from './model.ts';

type Item = Clip | Marker;
type Edge = 'start' | 'end' | 'move';
type Selection = { kind: 'clips' | 'markers'; index: number };
const onset = (item: Item) => 'start' in item ? item.start : item.sample;
const fmt = (sample: number) => Number((sample / FS).toFixed(4)) + ' s';
const describe = (item: Item) => 'track' in item
  ? `${NAMES[item.track]} · ${fmt(item.start)}–${fmt(item.end)}`
  : `${item.label} · ${fmt(item.sample)}`;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

function editable(recipe: Recipe) {
  const draft = structuredClone(recipe);
  const timeline: Timeline = draft.timeline ?? { seconds: SECONDS, clips: [], markers: [] };
  return { ...draft, timeline };
}

function defaultLength(recipe: Recipe, id: SourceId) {
  if (!timedEvent(id)) return 5 * FS;
  const p = recipe.strips[id].params;
  const ms = p.width ?? p.duration ?? p.hold ?? (p.decay! * 3);
  return Math.max(minClipLength(id), Math.round(ms * FS / 1000));
}

/** A move keeps the duration constant. Trim handles stop at adjoining clips. */
function moved(recipe: Recipe, source: Item, delta: number, edge: Edge): Item {
  const n = samplesOf(recipe);
  if ('sample' in source) return { ...source, sample: clamp(source.sample + delta, 0, n - 1) };
  let lo = 0, hi = n;
  for (const c of recipe.timeline?.clips ?? []) {
    if (c.track !== source.track) continue;
    if (c.end <= source.start) lo = Math.max(lo, c.end);
    if (c.start >= source.end) hi = Math.min(hi, c.start);
  }
  const { start, end } = source;
  const result = { ...source };
  const minimum = minClipLength(source.track);
  if (edge === 'start') result.start = clamp(start + delta, lo, end - minimum);
  else if (edge === 'end') result.end = clamp(end + delta, start + minimum, hi);
  else {
    result.start = clamp(start + delta, lo, hi - (end - start));
    result.end = result.start + end - start;
  }
  result.fade = Math.min(result.fade, Math.floor((result.end - result.start) / 2));
  return result;
}

const markup = `
  <div class="tl-bar">
    <label>Recording<select id="tl-seconds" title="Changing length regenerates the entire source recording"></select></label>
    <label>Track<select id="tl-track"></select></label>
    <label>Cursor (s)<input id="tl-time" type="number" min="0" step="any"></label>
    <button id="tl-add" class="tl-primary">+ Clip</button>
    <button id="tl-marker">+ Marker</button>
    <div class="tl-options">
      <label><input type="checkbox" id="tl-all"> All tracks</label>
      <label>Zoom<select id="tl-zoom">
        <option value="1">Fit</option><option value="2">2×</option>
        <option value="4">4×</option><option value="8">8×</option><option value="16">16×</option>
      </select></label>
    </div>
  </div>
  <div id="tl-scroll" tabindex="0" aria-label="Track timeline">
    <div id="tl-lanes"></div>
  </div>
  <div class="tl-foot">
    <span id="tl-hint"></span>
    <output id="tl-count"></output>
  </div>
  <form id="tl-edit" hidden>
    <label>Selected item<select id="tl-selected"></select></label>
    <label>Units<select id="tl-units">
      <option value="seconds">Seconds</option><option value="samples">Samples</option>
    </select></label>
    <label>Start<input id="tl-start" type="number" min="0" required></label>
    <label id="tl-text">Marker name<input id="tl-label" maxlength="64" required></label>
    <fieldset id="tl-shape">
      <label>Duration<input id="tl-duration" type="number" required></label>
      <label title="Raised cosine on each edge. Maximum half the duration.">Fade per edge<input id="tl-fade" type="number" min="0" required></label>
      <label title="Multiplies the track gain">Gain in ×<input type="number" id="tl-from" min="0" max="${MAX_GAIN}" step="any" required></label>
      <label title="Multiplies the track gain">Gain out ×<input type="number" id="tl-to" min="0" max="${MAX_GAIN}" step="any" required></label>
      <label id="tl-tune"><input id="tl-retune" type="checkbox"> Retune</label>
      <fieldset id="tl-pitch">
        <label>From Hz<input id="tl-hz-from" type="number" step="any" required></label>
        <label>To Hz<input id="tl-hz-to" type="number" step="any" required></label>
      </fieldset>
    </fieldset>
    <div class="tl-action">
      <button type="submit" id="tl-apply" class="tl-primary">Apply</button>
      <button type="button" id="tl-remove">Remove</button>
    </div>
  </form>
  <div id="tl-status" role="status"></div>
  <details class="tl-help">
    <summary>Timing and keyboard controls</summary>
    <p>Set the cursor on the ruler or a lane. Add a clip to unmute that track and play it only inside its clips. A timed blink, saccade, EMG burst, pop or contact fault replaces automatic events on that track. Clip gain multiplies the mixer fader. Solo and bypass still apply.</p>
    <p>Drag a clip to move it or drag either end to trim it. Arrow keys move a focused item by one sample. Hold Shift for one second, or Alt to adjust the end. Use Apply for numeric edits. End samples are exclusive. Markers annotate the recording without changing the EEG.</p>
    <p>Removing the final clip restores a full-length source or mutes an artifact track. Changing recording length regenerates the complete signal and keeps all clips and markers that fit. Shorter lengths are blocked if anything would be lost.</p>
  </details>`;

export function mountTimeline(host: HTMLElement, onEdit: (recipe: Recipe) => void,
  onSelect: (id: SourceId) => void, onSeek: (seconds: number) => void) {
  host.innerHTML = markup;
  const get = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>('#tl-' + id)!;
  const inp = (id: string) => get<HTMLInputElement>(id);
  const sel = (id: string) => get<HTMLSelectElement>(id);
  const button = (id: string) => get<HTMLButtonElement>(id);
  const scroll = get('scroll'), lanes = get('lanes'), time = inp('time');
  const form = get<HTMLFormElement>('edit');
  for (const value of DURATIONS) sel('seconds').add(new Option(value + ' s', String(value)));
  let recipe: Recipe, track: SourceId;
  let cursor = 0, selection: Selection | undefined;
  const itemAt = (s?: Selection) => s && recipe.timeline?.[s.kind][s.index];
  const selected = () => itemAt(selection);
  const percent = (n: number) => 100 * n / samplesOf(recipe) + '%';
  const idOf = (s: Selection) => `${s.kind}-${s.index}`;
  const fromButton = (b: HTMLElement): Selection =>
    ({ kind: b.dataset.kind as Selection['kind'], index: Number(b.dataset.index) });

  function status(message = '', error = false) {
    get('status').classList.toggle('tl-warning', error);
    get('status').textContent = message;
  }
  function commit(draft: Recipe, change?: Selection) {
    let next: Recipe;
    try {
      next = parseRecipe(draft);
    } catch (e) {
      status(e instanceof Error ? e.message : 'Invalid timeline edit.', true);
      return false;
    }
    selection = change;
    status();
    onEdit(next);
    return true;
  }
  function setCursor(sample: number, seek = true) {
    cursor = clamp(sample, 0, samplesOf(recipe) - 1);
    time.value = String(cursor / FS);
    lanes.style.setProperty('--tl-cursor', percent(cursor));
    if (seek) onSeek(cursor / FS);
  }
  function revealPosition() {
    const ruler = get('ruler');
    const x = cursor / samplesOf(recipe) * ruler.clientWidth;
    const visible = scroll.clientWidth - ruler.offsetLeft;
    if (x < scroll.scrollLeft || x > scroll.scrollLeft + visible) scroll.scrollLeft = x - visible / 3;
  }
  function choose(s: Selection, focus = false) {
    const item = itemAt(s);
    if (!item) return;
    if ('track' in item && item.track !== track) onSelect(item.track);
    selection = s;
    setCursor(onset(item));
    status();
    draw();
    revealPosition();
    if (focus) get(idOf(s)).focus({ preventScroll: true });
  }
  function replace(s: Selection, item: Item, focus = false) {
    const draft = editable(recipe);
    if ('track' in item) draft.timeline.clips[s.index] = item;
    else draft.timeline.markers[s.index] = item;
    if (!commit(draft, s)) return false;
    choose(s, focus);
    return true;
  }

  // Pointer moves update only the preview. A complete drag contributes one history entry.
  function place(b: HTMLButtonElement, item: Item) {
    b.style.left = percent(onset(item));
    b.title = describe(item);
    b.setAttribute('aria-label', (('track' in item) ? 'Edit clip ' : 'Edit marker ') + b.title);
    if ('track' in item) {
      b.style.width = percent(item.end - item.start);
      const top = (gain: number) => 100 - gain * 90 / MAX_GAIN + '%';
      const edge = 100 * item.fade / (item.end - item.start);
      b.style.setProperty('--tl-gain',
        `polygon(0 100%, ${edge}% ${top(item.from)}, ${100 - edge}% ${top(item.to)}, 100% 100%)`);
      const pitch = item.hzFrom === undefined ? '' : `  ·  ${item.hzFrom}→${item.hzTo} Hz`;
      const label = `${item.from}→${item.to}×${pitch}`;
      b.querySelector('.tl-caption')!.textContent = label;
      b.title += ' · ' + label;
    } else {
      b.textContent = item.label;
    }
  }
  function addItem(lane: HTMLElement, s: Selection) {
    const item = itemAt(s)!;
    const b = document.createElement('button');
    b.id = 'tl-' + idOf(s);
    b.className = 'tl-item ' + (s.kind === 'clips' ? 'tl-clip' : 'tl-flag');
    b.dataset.kind = s.kind;
    b.dataset.index = String(s.index);
    b.setAttribute('aria-pressed', String(item === selected()));
    if (s.kind === 'clips') {
      b.innerHTML = '<span data-edge="start"></span><span class="tl-caption"></span><span data-edge="end"></span>';
    }
    place(b, item);
    lane.append(b);
  }
  // Stagger nearby flags into separate rows. An unusually dense group still
  // has a precise time pin and a keyboard-selectable entry in the item list.
  function arrangeMarkers() {
    const lane = get('markers');
    if (!lane?.clientWidth) return;
    for (const b of lane.querySelectorAll('.tl-pin')) b.classList.remove('tl-pin');
    const flags = [...lane.querySelectorAll<HTMLButtonElement>('.tl-flag')].map(b => ({
      b, x: onset(itemAt(fromButton(b))!) / samplesOf(recipe) * lane.clientWidth, width: b.offsetWidth,
    })).sort((a, b) => a.x - b.x);
    const ends: number[] = [];
    for (const { b, x, width } of flags) {
      const leftward = x + width > lane.clientWidth;
      const left = x - (leftward ? width : 0);
      let row = ends.findIndex(end => end <= left);
      if (row < 0) row = ends.length;
      ends[row] = left + width + 3;
      b.classList.toggle('tl-end', leftward);
      b.classList.toggle('tl-pin', row >= 4);
      b.style.top = 6 + Math.min(4, row) * 27 + 'px';
    }
    lane.style.height = 37 + clamp(ends.length - 1, 0, 4) * 27 + 'px';
  }
  let lastWidth = 0;
  new ResizeObserver(() => {
    if (lanes.clientWidth === lastWidth) return;
    lastWidth = lanes.clientWidth;
    requestAnimationFrame(arrangeMarkers);
  }).observe(lanes);
  lanes.onpointerdown = e => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('.tl-item');
    if (!b || e.button !== 0 || !e.isPrimary) return;
    const s = fromButton(b), item = itemAt(s)!;
    const edge = ((e.target as HTMLElement).dataset.edge || 'move') as Edge;
    const x = e.clientX;
    const scale = samplesOf(recipe) / b.parentElement!.getBoundingClientRect().width;
    let preview: Item | undefined;
    b.setPointerCapture(e.pointerId);
    b.onpointermove = ev => {
      if (ev.pointerId !== e.pointerId || (!preview && Math.abs(ev.clientX - x) < 2)) return;
      preview = moved(recipe, item, Math.round((ev.clientX - x) * scale), edge);
      place(b, preview);
      status(describe(preview));
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      b.onpointermove = b.onpointerup = b.onpointercancel = b.onlostpointercapture = null;
      if (preview && ev.type === 'pointerup') {
        if (!replace(s, preview, true)) draw();
      } else {
        place(b, item);
        status();
      }
    };
    b.onpointerup = b.onpointercancel = b.onlostpointercapture = finish;
  };
  lanes.onkeydown = e => {
    const b = (e.target as HTMLElement).closest('.tl-item');
    if (!(b instanceof HTMLButtonElement) || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const s = fromButton(b);
    const delta = (e.shiftKey ? FS : 1) * (e.key === 'ArrowLeft' ? -1 : 1);
    replace(s, moved(recipe, itemAt(s)!, delta, e.altKey ? 'end' : 'move'), true);
  };
  lanes.onclick = e => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('.tl-item');
    if (b) return choose(fromButton(b), true);
    const lane = (e.target as HTMLElement).closest<HTMLElement>('.tl-axis');
    if (!lane) return;
    const bounds = lane.getBoundingClientRect();
    setCursor(Math.round((e.clientX - bounds.left) * samplesOf(recipe) / bounds.width));
    if (lane.dataset.track && lane.dataset.track !== track) onSelect(lane.dataset.track as SourceId);
  };
  function lane(label: string, id?: SourceId) {
    const row = document.createElement('div');
    row.className = 'tl-row';
    const name = document.createElement(id ? 'button' : 'span');
    name.className = 'tl-name';
    name.textContent = label;
    const axis = document.createElement('div');
    axis.className = 'tl-axis';
    axis.title = 'Click to move the cursor';
    if (id) {
      axis.dataset.track = id;
      row.dataset.active = String(id === track);
      row.dataset.muted = String(!audible(recipe, id));
      if (isArtifact(id)) row.classList.add('tl-artifact');
      name.setAttribute('aria-pressed', String(id === track));
      name.title = `Select ${label} · ${audible(recipe, id) ? 'In mix' : 'Outside mix'}`;
      name.onclick = () => onSelect(id);
    }
    row.append(name, axis);
    lanes.append(row);
    return axis;
  }
  function draw() {
    const { clips, markers } = recipe.timeline ?? { clips: [], markers: [] };
    const x = scroll.scrollLeft, y = scroll.scrollTop;
    lanes.replaceChildren();
    const ruler = lane('Time · s');
    ruler.id = 'tl-ruler';
    const ticks = 6 * Number(sel('zoom').value);
    for (let i = 0; i <= ticks; i++) {
      const tick = document.createElement('span');
      tick.style.left = i * 100 / ticks + '%';
      tick.textContent = String(i * durationOf(recipe) / ticks);
      ruler.append(tick);
    }
    const mark = lane('Markers');
    mark.id = 'tl-markers';
    markers.forEach((_, index) => addItem(mark, { kind: 'markers', index }));
    const picker = sel('selected');
    picker.replaceChildren(new Option('Choose an item', ''));
    for (const id of TRACKS) {
      const hasClips = clips.some(c => c.track === id);
      if (id === 'events' && !hasClips && recipe.state !== 'n2' && recipe.state !== 'n3') continue;
      if (id !== track && !hasClips && !inp('all').checked && !audible(recipe, id)) continue;
      const axis = lane(NAMES[id], id);
      if (hasClips) clips.forEach((c, index) => {
        if (c.track === id) addItem(axis, { kind: 'clips', index });
      });
      else axis.textContent = audible(recipe, id) ? 'Whole recording' : 'Outside mix';
    }
    markers.forEach((m, index) => picker.add(new Option(describe(m), 'markers-' + index)));
    clips.forEach((c, index) => picker.add(new Option(describe(c), 'clips-' + index)));
    const item = selected();
    if (item && selection) picker.value = idOf(selection);
    form.hidden = !clips.length && !markers.length;
    const clip = item && 'track' in item ? item : undefined;
    const pitch = clip && canRetune(clip.track);
    const isMarker = !!item && !clip;
    get('shape').hidden = get<HTMLFieldSetElement>('shape').disabled = !clip;
    get('text').hidden = inp('label').disabled = !isMarker;
    get('tune').hidden = !pitch;
    inp('retune').checked = clip?.hzFrom !== undefined;
    toggleHz();
    if (clip) {
      inp('from').value = String(clip.from);
      inp('to').value = String(clip.to);
      if (pitch) {
        const [, , , lo, hi] = DIALS[clip.track].find(([key]) => key === 'hz')!;
        const hz = recipe.strips[clip.track].params.hz!;
        for (const [key, value] of [['hz-from', clip.hzFrom], ['hz-to', clip.hzTo]] as const) {
          inp(key).min = String(lo);
          inp(key).max = String(hi);
          inp(key).value = String(value ?? hz);
        }
      }
    }
    if (item && 'label' in item) inp('label').value = item.label;
    for (const element of [sel('units').parentElement!, inp('start').parentElement!, button('apply'),
      button('remove')]) element.hidden = !item;
    const last = clip && clips.filter(c => c.track === clip.track).length === 1;
    button('remove').title = last ? isArtifact(clip.track)
      ? 'Remove last clip and mute the artifact' : 'Remove last clip and restore whole track' : 'Remove selected item';
    if (item) fillTimes(item);
    const count = (n: number, name: string) => `${n} ${name}${n === 1 ? '' : 's'}`;
    get('count').textContent = count(clips.length, 'clip') + ' · ' + count(markers.length, 'marker');
    const mode = timedEvent(track) ? 'One event per clip replaces automatic events.' :
      'Clips restrict this track to their intervals.';
    get('hint').textContent = mode + ' Drag a clip to move it or pull an edge to trim.';
    arrangeMarkers();
    scroll.scrollLeft = x;
    scroll.scrollTop = y;
  }

  function toggleHz() {
    get('pitch').hidden = get<HTMLFieldSetElement>('pitch').disabled = !inp('retune').checked;
  }
  function factor() { return sel('units').value === 'seconds' ? FS : 1; }
  function fillTimes(item: Item) {
    const set = (key: string, value: number) => {
      inp(key).step = factor() === 1 ? '1' : 'any';
      inp(key).value = String(value / factor());
    };
    set('start', onset(item));
    if ('track' in item) {
      set('duration', item.end - item.start);
      set('fade', item.fade);
    }
  }
  inp('retune').onchange = toggleHz;
  sel('units').onchange = () => { if (selected()) fillTimes(selected()!); };
  sel('selected').onchange = () => {
    if (sel('selected').value) choose(fromButton(get(sel('selected').value)));
    else { selection = undefined; draw(); }
  };
  sel('track').onchange = () => onSelect(sel('track').value as SourceId);
  inp('all').onchange = draw;
  sel('zoom').onchange = () => {
    lanes.style.setProperty('--tl-zoom', sel('zoom').value);
    draw();
    revealPosition();
  };
  time.onchange = () => {
    if (!Number.isFinite(time.valueAsNumber)) time.value = String(cursor / FS);
    setCursor(Math.round(time.valueAsNumber * FS));
    revealPosition();
  };
  sel('seconds').onchange = () => {
    const draft = editable(recipe);
    const seconds = Number(sel('seconds').value);
    draft.timeline.seconds = seconds;
    if (draft.timeline.clips.some(c => c.end > seconds * FS) ||
        draft.timeline.markers.some(m => m.sample >= seconds * FS)) {
      sel('seconds').value = String(durationOf(recipe));
      return status('Move or remove the items beyond ' + seconds + ' s before shortening the recording.', true);
    }
    if (commit(draft, selection)) status('The full recording has been regenerated at the new length.');
  };
  button('add').onclick = () => {
    const draft = editable(recipe);
    const clips = draft.timeline.clips;
    // Advance over existing clips on this lane. Never overwrite an interval.
    const min = minClipLength(track);
    let start = cursor, limit = samplesOf(recipe);
    const existing = clips.filter(c => c.track === track).sort((a, b) => a.start - b.start);
    for (const c of existing) {
      if (c.end <= start) continue;
      if (c.start >= start + min) { limit = c.start; break; }
      start = c.end;
    }
    if (limit - start < min) return status('No space here. Move the cursor to an earlier gap.', true);
    const span = Math.min(defaultLength(recipe, track), limit - start);
    const fade = isArtifact(track) ? 0 : Math.min(Math.round(FS / 10), Math.floor(span / 2));
    const s: Selection = { kind: 'clips', index: clips.length };
    clips.push({ track, start, end: start + span, fade, from: 1, to: 1 });
    draft.strips[track].mute = false;
    if (commit(draft, s)) {
      choose(s);
      if (!audible(draft, track)) status('Clip added outside the mix. Check bypass, solo and track gain.', true);
    }
  };
  button('marker').onclick = () => {
    const draft = editable(recipe);
    const markers = draft.timeline.markers;
    const s: Selection = { kind: 'markers', index: markers.length };
    let index = markers.length + 1;
    while (markers.some(m => m.label === 'Marker ' + index)) index++;
    markers.push({ sample: cursor, label: 'Marker ' + index });
    if (commit(draft, s)) {
      choose(s);
      inp('label').select();
    }
  };
  button('remove').onclick = () => {
    const item = selected();
    if (!selection || !item) return;
    const draft = editable(recipe);
    draft.timeline[selection.kind].splice(selection.index, 1);
    const muted = 'track' in item && isArtifact(item.track) &&
      !draft.timeline.clips.some(c => c.track === item.track);
    if (muted) {
      const strip = draft.strips[item.track];
      strip.mute = true;
      strip.solo = false;
    }
    if (commit(draft) && muted) status('Artifact muted after removing its final clip.');
  };
  form.onsubmit = e => {
    e.preventDefault();
    const item = selected();
    if (!selection || !item) return;
    const sample = (key: string) => Math.round(inp(key).valueAsNumber * factor());
    const start = sample('start');
    if ('sample' in item) {
      replace(selection, { sample: start, label: inp('label').value.trim() });
      return;
    }
    const duration = sample('duration');
    if (duration < minClipLength(item.track) || start + duration > samplesOf(recipe)) {
      return status(`Use at least ${minClipLength(item.track)} samples and stay within ${durationOf(recipe)} s.`, true);
    }
    if (sample('fade') * 2 > duration) return status('The fade per edge cannot exceed half the clip.', true);
    replace(selection, {
      track: item.track, start, end: start + duration, fade: sample('fade'),
      from: inp('from').valueAsNumber, to: inp('to').valueAsNumber,
      ...(inp('retune').checked ? { hzFrom: inp('hz-from').valueAsNumber, hzTo: inp('hz-to').valueAsNumber } : {}),
    });
  };
  return {
    show(next: Recipe, id: SourceId) {
      recipe = next;
      if (track !== id) {
        const index = recipe.timeline?.clips.findIndex(c => c.track === id) ?? -1;
        selection = index >= 0 ? { kind: 'clips', index } : undefined;
      }
      track = id;
      const item = selected();
      if (!item || ('track' in item && item.track !== track)) selection = undefined;
      sel('track').replaceChildren();
      for (const key of TRACKS) {
        if (key === 'events' && next.state !== 'n2' && next.state !== 'n3') continue;
        sel('track').add(new Option(NAMES[key], key));
      }
      sel('track').value = id;
      sel('seconds').value = String(durationOf(next));
      time.max = String((samplesOf(recipe) - 1) / FS);
      setCursor(cursor, false);
      status();
      draw();
    },
  };
}
