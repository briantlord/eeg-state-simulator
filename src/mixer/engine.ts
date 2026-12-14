import { applyReference } from '../analysis/referencing.ts';
import { baseline } from './baseline.ts';
import { background, infra } from './bed.ts';
import { connectivity, rhythm } from './rhythms.ts';
import { spindleTrack } from './spindles.ts';
import { audible, blank, IDS, N, preset, type Recipe, type Signals, type SourceId } from './model.ts';

export interface MixResult {
  mix: Signals;
  source: Signals;
  original: Signals;
  starts: number[];
  neutral: boolean;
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
  const cache = new Map<SourceId, Entry>();

  return function render(recipe: Recipe, selected: SourceId): MixResult {
    const { seed, state, strips } = recipe;
    const defaults = preset(state, seed, recipe.reference);
    const id = state + '/' + seed;
    if (identity !== id) {
      reference = baseline(state, seed);
      base = reference;
      depth = defaults.strips.infra.params.depth!;
      identity = id;
      starts = [];
      cache.clear();
    }
    if (depth !== strips.infra.params.depth) {
      const next = strips.infra.params.depth!;
      base = next === defaults.strips.infra.params.depth ? reference : baseline(state, seed, next);
      depth = next;
      cache.clear();
    }

    function track(id: SourceId): Signals {
      const p = strips[id].params;
      const key = JSON.stringify(p);
      const cached = cache.get(id);
      if (cached?.key === key) return cached.data;
      const native = base.bank[id];
      let data: Signals;
      switch (id) {
        case 'alpha': case 'beta': case 'theta': case 'delta':
          data = rhythm(id, seed, native, p, state, depth); break;
        case 'spindles': {
          const edited = spindleTrack(base, seed, p);
          starts = edited.starts;
          data = edited.signals;
          break;
        }
        case 'background': data = background(native, state, p); break;
        case 'infra': data = infra(native, seed, p, state); break;
        case 'connectivity': data = connectivity(seed, p); break;
        case 'events': case 'recording': data = native; break;
      }
      cache.set(id, { key, data });
      return data;
    }

    // A preview edit on a muted insert must leave the raw mix bit-for-bit intact.
    // Depth is a carrier control, independent of the infra-slow voltage fader.
    const neutral = base === reference && IDS.every(key => {
      const standard = defaults.strips[key];
      if (standard.mute) return !audible(recipe, key);
      const strip = strips[key];
      return audible(recipe, key) && strip.gain === standard.gain &&
        Object.keys(standard.params).every(name => standard.params[name] === strip.params[name]);
    });
    const sum = neutral ? reference.original : blank();
    // Rebuild from active strips to avoid drift, and get exact silence when all are muted.
    if (!neutral) for (const id of IDS) {
      if (!audible(recipe, id)) continue;
      const gain = strips[id].gain;
      for (const [c, row] of track(id).entries()) {
        const dest = sum[c]!;
        for (let i = 0; i < N; i++) dest[i] = dest[i]! + gain * row[i]!;
      }
    }
    const refer = (buffer: Signals) => applyReference(buffer, recipe.reference).channels;
    const source = refer(track(selected));
    const gain = strips[selected].gain;
    for (const row of source) for (let i = 0; i < N; i++) row[i] = row[i]! * gain;
    return {
      mix: refer(sum), source, original: refer(reference.original), neutral,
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
