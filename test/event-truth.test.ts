import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeState } from '../src/core/generators/compose.ts';
import { replayEventWaveform } from '../src/core/generators/graphoelements.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { releasedOptions } from '../src/core/release.ts';
import { eventSpan, eventsInWindow, makeEventList, type EventList } from '../src/core/types/event.ts';

const fs = 256;
const n = 90 * fs;

for (const [state, model] of [['n2', {}], ['n3', {}], ['n3', { spectralModel: 'hmc-v4' }],
  ['n3', { spectralModel: 'regional-v5', participantSeed: 0 }]] as const) {
  const name = 'spectralModel' in model ? model.spectralModel : 'reference';
  test(`${state} ${name} serialized events reproduce the entire full-minus-suppressed recording`, () => {
    const on = composeState(1000, state, n, fs, releasedOptions(model));
    const off = composeState(1000, state, n, fs, releasedOptions({ ...model, suppressGraphoelements: true }));
    assert.deepEqual(on.events, off.events);
    assert.equal(off.truth.graphoelementGain, 0);
    const gain = on.truth.graphoelementGain;
    assert.equal(gain, 10 ** (on.truth.snrDb / 20));
    const list: EventList = JSON.parse(JSON.stringify(makeEventList(on.events)));
    assert.equal(list.schemaVersion, 3);
    assert.equal(new Set(list.events.map(e => e.id)).size, list.events.length);
    if (name === 'reference') assert.ok(list.events.some(e => e.projection.truncated));
    assert.ok(list.events.some(e => e.projection.weights.some(w => w < -0.25)));
    if (state === 'n2') {
      for (const type of ['spindle_fast', 'spindle_slow', 'kcomplex']) {
        assert.ok(list.events.some(e => e.type === type));
      }
    } else {
      assert.ok(list.events.some(e => e.projection.delaySamples.some(d => d > 0)));
    }

    // Reconstruct independently from the serialized run-level schedule in onset order.
    const replay = ALL_CHANNELS.map(() => new Float64Array(n));
    for (const e of list.events) {
      const p = e.projection;
      const wave = replayEventWaveform(e);
      assert.equal(p.startSample, Math.round(e.onset * fs));
      assert.equal(p.sampleCount, Math.round(e.duration * fs));
      assert.equal(p.sampleRateHz, fs);
      assert.equal(wave.length, p.sampleCount);
      assert.equal(p.weights.length, ALL_CHANNELS.length);
      assert.equal(p.delaySamples.length, ALL_CHANNELS.length);
      const ranked = p.weights.map((w, c) => ({ label: ALL_CHANNELS[c], magnitude: Math.abs(w) }))
        .filter(x => x.magnitude > 0.25).sort((a, b) => b.magnitude - a.magnitude);
      assert.deepEqual(e.channels, ranked.map(x => x.label));
      let first = n, last = -1, clipped = false;
      for (const [c, w] of p.weights.entries()) {
        if (w === 0) continue;
        const local: number[] = [];
        for (let i = 0; i < wave.length; i++) {
          const j = p.startSample + p.delaySamples[c]! + i;
          if (j < 0 || j >= n) { clipped = true; continue; }
          first = Math.min(first, j);
          last = Math.max(last, j);
          local.push(w * wave[i]!);
          replay[c]![j] = replay[c]![j]! + gain * w * wave[i]!;
        }
        const peakToPeak = local.length ? Math.max(...local) - Math.min(...local) : 0;
        assert.ok(Math.abs(peakToPeak - p.peakToPeakUv[c]!) < 1e-10);
      }
      assert.equal(p.observedStartSample, first);
      assert.equal(p.observedEndSample, last + 1);
      assert.equal(p.truncated, clipped);
    }
    let maxError = 0;
    for (const [c, channel] of replay.entries()) {
      for (let i = 0; i < n; i++) {
        const difference = on.channels[c]![i]! - off.channels[c]![i]!;
        maxError = Math.max(maxError, Math.abs(channel[i]! - difference));
      }
    }
    assert.ok(maxError < 1e-10, `largest event replay error ${maxError} uV`);
  });
}

test('window membership and trace spans use half-open sampled bounds, including delayed tails', () => {
  const e = composeState(1000, 'n3', n, fs, releasedOptions()).events.find(e =>
    e.projection.observedEndSample > e.projection.startSample + e.projection.sampleCount)!;
  const list = makeEventList([e]);
  const { onset, duration } = eventSpan(e);
  assert.equal(eventsInWindow(list, 0, onset).length, 0);
  assert.equal(eventsInWindow(list, onset + duration, n / fs).length, 0);
  assert.deepEqual(eventsInWindow(list, e.onset + e.duration, onset + duration), [e]);
  assert.equal(eventsInWindow(list, onset, onset).length, 0);
  const empty = { ...e, projection: { ...e.projection, observedStartSample: n, observedEndSample: n } };
  assert.equal(eventsInWindow(makeEventList([empty]), 0, n / fs + 1).length, 0);
});
