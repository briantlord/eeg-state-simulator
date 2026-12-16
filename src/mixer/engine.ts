import { applyReference } from '../analysis/referencing.ts';
import { baseline } from './baseline.ts';
import { background, infra } from './bed.ts';
import { connectivity, rhythm } from './rhythms.ts';
import { spindleTrack } from './spindles.ts';
import { generateArtifact } from './artifacts/render.ts';
import type { ArtifactTrack, Span } from './artifacts/types.ts';
import { automate, automateArtifact, includes, lane, spansFor } from './automation.ts';
import { ARTIFACTS, audible, blank, FS, IDS, isArtifact, samplesOf, preset,
  type ArtifactId, type BaseId, type Marker, type Recipe, type Signals, type SourceId } from './model.ts';

export interface ArtifactInfo {
  id: ArtifactId;
  spans: Span[];
  coverage?: Span[];
  active: boolean;
}

export interface MixResult {
  mix: Signals;
  source: Signals;
  original: Signals;
  /** Selected spindle preview in seconds, including when the strip is muted. */
  starts: number[];
  /** Active spindle onset samples in the mix, independent of preview selection. */
  spindleOnsets: number[];
  neutral: boolean;
  added: ArtifactId[];
  artifact?: ArtifactInfo;
  annotations: ArtifactInfo[];
  markers?: Marker[];
}

type Entry = { key: string; data: Signals };

/** Worker-local cache. Transfer only new rereferenced arrays, never its inputs.
 * Keep the unedited Reference available for exact A/B even after depth changes. */
export function createMixer() {
  let identity: string | undefined;
  let reference: ReturnType<typeof baseline>;
  let base: typeof reference;
  let depth: number;
  let starts: number[] = [];
  const cache = new Map<BaseId, Entry>();
  const inserts = new Map<ArtifactId, { key: string; data: ArtifactTrack }>();

  return function render(recipe: Recipe, selected: SourceId): MixResult {
    const { seed, state, strips } = recipe;
    const defaults = preset(state, seed, recipe.reference);
    const n = samplesOf(recipe);
    const id = state + '/' + seed + '/' + n;
    if (identity !== id) {
      reference = baseline(state, seed, undefined, n);
      base = reference;
      depth = defaults.strips.infra.params.depth!;
      identity = id;
      inserts.delete('ecg');
      starts = [];
      cache.clear();
    }
    if (depth !== strips.infra.params.depth) {
      const next = strips.infra.params.depth!;
      base = next === defaults.strips.infra.params.depth ? reference : baseline(state, seed, next, n);
      depth = next;
      cache.clear();
    }

    function artifact(id: ArtifactId): ArtifactTrack {
      const p = strips[id].params;
      // ECG follows the recording's actual heart. Other inserts depend on
      // the independent artifact seed and can be reused across state changes.
      const clips = lane(recipe, id);
      const key = JSON.stringify([id === 'ecg' ? identity : recipe.artifactSeed, p, n, clips]);
      const previous = inserts.get(id);
      if (previous?.key === key) return previous.data;
      const raw = generateArtifact(id, recipe.artifactSeed, p, reference, n, clips);
      const data = automateArtifact(raw, clips);
      inserts.set(id, { key, data });
      return data;
    }

    function track(id: BaseId): Signals {
      const p = strips[id].params;
      const clips = lane(recipe, id);
      const key = JSON.stringify([p, clips]);
      const cached = cache.get(id);
      if (cached?.key === key) return cached.data;
      const native = base.bank[id];
      let data: Signals;
      switch (id) {
        case 'alpha': case 'beta': case 'theta': case 'delta':
          data = rhythm(id, seed, native, p, state, depth); break;
        case 'spindles': {
          const edited = spindleTrack(base, seed, p);
          starts = clips.length ? edited.starts.filter(t => includes(clips, t * FS)) : edited.starts;
          data = edited.signals;
          break;
        }
        case 'background': data = background(native, state, p); break;
        case 'infra': data = infra(native, seed, p, state); break;
        case 'connectivity': data = connectivity(seed, p, n); break;
        case 'events': case 'recording': data = native; break;
      }
      data = automate(data, clips, p.hz);
      cache.set(id, { key, data });
      return data;
    }

    // A preview edit on a muted insert must leave the raw mix bit-for-bit intact.
    // Depth is a carrier control, independent of the infra-slow voltage fader.
    const untouched = base === reference && IDS.every(key => {
      const standard = defaults.strips[key];
      if (standard.mute) return !audible(recipe, key);
      const strip = strips[key];
      return audible(recipe, key) && !lane(recipe, key).length && strip.gain === standard.gain &&
        Object.keys(standard.params).every(name => standard.params[name] === strip.params[name]);
    });
    const added = ARTIFACTS.filter(id => audible(recipe, id));
    const neutral = untouched && added.length === 0;
    const sum = untouched
      ? (neutral ? reference.original : reference.original.map(row => row.slice()))
      : blank(n);

    function add(signals: Signals, gain: number) {
      for (const [c, row] of signals.entries()) {
        const dest = sum[c]!;
        for (let i = 0; i < n; i++) dest[i] = dest[i]! + gain * row[i]!;
      }
    }
    if (!untouched) for (const id of IDS) {
      if (audible(recipe, id)) add(track(id), strips[id].gain);
    }
    // Apply contamination to raw sensor voltages, including the mastoids.
    // A reference electrode fault can therefore spread or disappear naturally.
    function info(id: ArtifactId): ArtifactInfo {
      const clips = lane(recipe, id);
      return {
        id, spans: artifact(id).spans, active: added.includes(id),
        ...(clips.length ? { coverage: spansFor(clips) } : {}),
      };
    }
    const annotations = added.map(id => {
      add(artifact(id).signals, strips[id].gain);
      return info(id);
    });
    const refer = (buffer: Signals) => applyReference(buffer, recipe.reference).channels;
    const source = refer(isArtifact(selected) ? artifact(selected).signals : track(selected));
    const gain = strips[selected].gain;
    for (const row of source) for (let i = 0; i < n; i++) row[i] = row[i]! * gain;
    const spindleOnsets: number[] = [];
    if (audible(recipe, 'spindles')) {
      // A neutral mix reuses the original buffer and may have skipped this track.
      // Resolve its current cached onsets even when previewing another source.
      if (untouched && selected !== 'spindles') track('spindles');
      for (const time of starts) {
        const sample = Math.round(time * FS);
        if (sample >= 0 && sample < n) spindleOnsets.push(sample);
      }
    }
    return {
      mix: refer(sum), source, original: refer(reference.original), neutral, added, annotations, spindleOnsets,
      ...(isArtifact(selected) ? { artifact: info(selected) } : {}),
      ...(recipe.timeline ? { markers: recipe.timeline.markers.map(m => ({ ...m })) } : {}),
      starts: selected === 'spindles' ? starts : [],
    };
  };
}

export type Command = { revision: number; recipe: Recipe; selected: SourceId };
export type Reply = { revision: number } & ({ result: MixResult } | { error: string });
export function serveMixer(port: Pick<Worker, 'postMessage' | 'onmessage'>) {
  const render = createMixer();
  port.onmessage = ({ data }: MessageEvent<Command>) => {
    const { revision, recipe, selected } = data;
    try {
      const result = render(recipe, selected);
      const transfer = [...result.mix, ...result.source, ...result.original].map(row => row.buffer);
      port.postMessage({ revision, result } satisfies Reply, transfer);
    } catch (err) {
      port.postMessage({ revision, error: err instanceof Error ? err.message : 'Source rendering failed.' } satisfies Reply);
    }
  };
}
