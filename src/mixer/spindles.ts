import { replayEventWaveform, synthesizeGraphoelements } from '../core/generators/graphoelements.ts';
import { Rng } from '../core/rng/xoshiro128pp.ts';
import type { GeneratedEvent } from '../core/types/event.ts';
import type { baseline } from './baseline.ts';
import { blank, FS, type Params } from './model.ts';

function spindle(e: GeneratedEvent) {
  return e.type === 'spindle_fast' || e.type === 'spindle_slow';
}

/** Auto keeps every native onset, including an empty epoch. An explicit rate
 * requests an exact count on a separate seed stream, using released N2 burst
 * templates with real signed projections. No other sleep events are inserted. */
export function spindleTrack(base: ReturnType<typeof baseline>, seed: number, p: Params) {
  const n = base.bank.spindles[0]!.length;
  const native = base.events.filter(spindle);
  const manual = p.density !== 0;
  if (!manual && p.duration === 1 && p.shift === 0) {
    return { signals: base.bank.spindles, starts: native.map(e => e.projection.startSample / FS).sort((a, b) => a - b) };
  }
  const count = manual ? p.density! * (n / FS) / 60 : native.length; // @lit-ok seconds per minute
  let templates = native;
  if (manual) {
    const events = synthesizeGraphoelements(seed, 'n2', n * 4, FS).events; // @lit-ok template pool spans four windows
    templates = events.filter(spindle);
    // A Poisson template pool can be empty. Use a fixed, populated fallback
    // pool while retaining this seed's event timing and waveform draws.
    if (!templates.length) templates = synthesizeGraphoelements(1, 'n2', n * 4, FS).events.filter(spindle); // @lit-ok same pool length
  }
  // Leave room for the longest duration edit without moving any onset.
  const last = n - 2 * Math.max(0, ...templates.map(e => e.projection.sampleCount));
  const signals = blank(n), starts: number[] = [];
  for (let j = 0; j < count; j++) {
    const event = templates[j % templates.length]!;
    const projection = event.projection;
    const sampleCount = Math.round(projection.sampleCount * p.duration!);
    const rng = Rng.substream(seed, `mixer/spindle/${j}`);
    const start = manual
      ? Math.round((j + rng.uniform(0.25, 0.75)) * last / count) // @lit-ok jitter inside central half of each time slot
      : projection.startSample;
    starts.push(start / FS);
    const wave = replayEventWaveform({
      ...event, params: { ...event.params, centreFreqHz: event.params.centreFreqHz! + p.shift! },
      projection: { ...projection, sampleCount, ...(manual ? { waveformRng: [...rng.saveState()] } : {}) },
    });
    for (const [c, row] of signals.entries()) {
      const offset = start + projection.delaySamples[c]!;
      const weight = projection.weights[c]! * base.eventGain;
      for (let i = Math.max(0, -offset); i < wave.length && i + offset < n; i++) {
        row[i + offset] = row[i + offset]! + wave[i]! * weight;
      }
    }
  }
  return { signals, starts: starts.sort((a, b) => a - b) };
}
