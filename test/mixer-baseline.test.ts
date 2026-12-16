import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeState, type ComposeOptions } from '../src/core/generators/compose.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { provisionalValue, scalarValue } from '../src/core/registry.ts';
import { releasedOptions } from '../src/core/release.ts';
import { STATE_IDS, type StateId } from '../src/core/types/state.ts';
import { baseline, renderNativeRhythm } from '../src/mixer/baseline.ts';
import { audible, FS, IDS, N, preset, type Signals } from '../src/mixer/model.ts';

function reference(state: StateId, seed: number, opts: ComposeOptions = {}) {
  return composeState(seed, state, N, FS, releasedOptions(opts));
}

function compare(expected: Signals, parts: Signals[], tolerance = 1e-9): void {
  assert.equal(expected.length, ALL_CHANNELS.length);
  let error = 0;
  for (const [c, row] of expected.entries()) {
    assert.equal(row.length, N);
    const sum = new Float64Array(N);
    for (const part of parts) {
      const trace = part[c]!;
      for (let i = 0; i < N; i++) sum[i] = sum[i]! + trace[i]!;
    }
    for (let i = 0; i < N; i++) error = Math.max(error, Math.abs(row[i]! - sum[i]!));
  }
  assert.ok(error <= tolerance, `Largest sample error ${error} exceeds ${tolerance} uV`);
}

for (const [seed, state] of STATE_IDS.entries()) {
  test(`mixer replays ${state} and separates the tilted background at all 21 electrodes`, () => {
    const { original, bank, events, eventGain } = baseline(state, seed);
    const full = reference(state, seed);
    compare(full.channels, [original], 0);
    assert.deepEqual(events, full.events);
    assert.equal(eventGain, full.truth.graphoelementGain);
    compare(original, Object.values(bank));
    compare(bank.connectivity, [], 0);
    const defaults = preset(state, seed, 'as-generated');
    compare(original, IDS.filter(id => audible(defaults, id)).map(id => bank[id]));

    // Probe the residual independently. An omitted mode, mis-scaled spindle,
    // or missed envelope would appear in this comparison even if the sum fit.
    const silentBackground = reference(state, seed, { backgroundGain: 0 });
    compare(original, [silentBackground.channels, bank.background]);
    const muted = reference(state, seed, { snrDb: -Infinity });
    compare(muted.channels, [bank.background, bank.recording, bank.infra]);
    for (const { generator: id, band: [lo, hi] } of full.truth.oscillations) {
      assert.ok(id === 'theta' || id === 'alpha' || id === 'delta' || id === 'beta');
      const hz = id === 'alpha' ? scalarValue('alpha_peak') : (lo + hi) / 2;
      const width = id === 'alpha' ? provisionalValue('alpha_bandwidth_sharp') : hi - lo;
      compare(bank[id], [renderNativeRhythm(id, seed, state, hz, width)], 0);
    }
  });
}

test('mixer keeps recording, spindle and other events separate from ongoing rhythms', () => {
  const seed = 79201;
  const { original, bank } = baseline('n3', seed);
  const noEvents = reference('n3', seed, { suppressGraphoelements: true });
  compare(original, [noEvents.channels, bank.spindles, bank.events]);
  assert.ok(bank.spindles.some(row => row.some(Boolean)));
  assert.ok(bank.events.some(row => row.some(Boolean)));
  const recording = reference('n3', seed, {
    backgroundGain: 0, snrDb: -Infinity, infraSlowCortical: false,
  });
  compare(recording.channels, [bank.recording], 0);
  const noTheta = reference('n3', seed, { n3Theta: false });
  compare(original, [noTheta.channels, bank.theta]);
  const noDelta = reference('n3', seed, { deltaAmplitudePpUv: 0 });
  compare(original, [noDelta.channels, bank.delta]);
});

test('infra-slow modulation changes the native carriers independently of additive voltage', () => {
  const seed = 77;
  const { original, bank } = baseline('rem', seed, 0);
  const native = baseline('rem', seed);
  compare(reference('rem', seed, { infraSlowModulation: false }).channels, [original], 0);
  compare(bank.infra, [native.bank.infra], 0);
  compare(bank.recording, [native.bank.recording], 0);
  compare(bank.background, [native.bank.background]);
  assert.notDeepEqual(bank.alpha[0], native.bank.alpha[0]);
  assert.notDeepEqual(bank.theta[0], native.bank.theta[0]);
});

test('composeState captures injected coupling cleanly without double-synthesizing drivers', () => {
  const seed = 42;
  const plain = reference('wake_ec', seed, { injectedCoupling: true });
  const captured = reference('wake_ec', seed, { injectedCoupling: true, captureComponents: true });
  compare(plain.channels, [captured.channels], 0);
  compare(captured.channels, Object.values(captured.components!));
  assert.ok(captured.components!.connectivity.some(row => row.some(Boolean)));
});
