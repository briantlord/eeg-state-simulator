import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeState } from '../src/core/generators/compose.ts';
import { N3_MODEL, slowEnvelope, validateSlowModel } from '../src/core/generators/slowWaveModel.ts';
import { releasedOptions } from '../src/core/release.ts';
import { resolveSpectrum } from '../src/core/spectrum.ts';

const fs = 256;
const seed = 73201;

test('random envelope is bounded, repeatable, and independent of requested recording length', () => {
  const x = slowEnvelope(seed, fs*120, fs, N3_MODEL);
  const y = slowEnvelope(seed, fs*60, fs, N3_MODEL);
  assert.deepEqual(x.slice(0, y.length), y);
  assert.notDeepEqual(y, slowEnvelope(seed+1, y.length, fs, N3_MODEL));
  assert.ok(x.every(v => v >= Math.exp(-N3_MODEL.envelopeDepth) && v <= Math.exp(N3_MODEL.envelopeDepth)));
  assert.ok(slowEnvelope(seed, 1024, fs, { ...N3_MODEL, envelopeDepth: 0 }).every(v => v === 1));
});

test('HMC v4 slow-wave trains preserve independently generated auxiliary streams and mark follower timing', () => {
  const render = (spectralModel: 'hmc-v3' | 'hmc-v4') =>
    composeState(seed, 'n3', 120*fs, fs, releasedOptions({spectralModel}));
  const v3 = render('hmc-v3'), v4 = render('hmc-v4');
  assert.equal(v3.truth.slowWaveModel, undefined);
  assert.deepEqual(v4.truth.slowWaveModel, N3_MODEL);
  assert.deepEqual(v4.ecg, v3.ecg);
  assert.deepEqual(v4.respirationPhase, v3.respirationPhase);
  assert.deepEqual(v4.respirationBelt, v3.respirationBelt);
  assert.notDeepEqual(v4.channels[0], v3.channels[0]);
  const waves = v4.events.filter(e => e.type === 'slow_oscillation')
    .sort((a,b) => Number(a.id.split('/').at(-1))-Number(b.id.split('/').at(-1)));
  // This seeded schedule draws 10 events. Six per minute is an expected rate.
  assert.equal(waves.length, 10);
  assert.equal(waves[0]!.params.trainFollower, 0);
  assert.ok(waves.some(w => w.params.trainFollower === 1));
  for (const [i, w] of waves.entries()) {
    if (!w.params.trainFollower) continue;
    const prior = waves[i-1]!;
    assert.ok(Math.abs(w.onset - (prior.onset + prior.duration)) < 1e-10);
    assert.equal(w.params.respCoupled, 0);
    assert.equal(w.params.respHazardKappa, 0);
  }
});

test('reject a mislabeled research candidate or invalid timing and amplitude controls', () => {
  for (const patch of [{ periodScale: 0 }, { envelopeDepth: -1 }, { trainProbability: 1 },
                       { ratePerMin: NaN }, { deltaScale: Infinity }, { amplitudeScale: -1 }]) {
    assert.throws(() => validateSlowModel({ ...N3_MODEL, ...patch }), /Invalid/);
  }
  const slowWaveOverride = N3_MODEL;
  assert.throws(() => composeState(12, 'n3', fs*30, fs, releasedOptions({
    spectralModel:'hmc-v4', slowWaveOverride,
  })), /unnamed N3/);
  assert.throws(() => composeState(12, 'n3', fs*30, fs, releasedOptions({
    spectralOverride:resolveSpectrum('n3','hmc-v3')!, slowWaveOverride, slowOscRatePerMin: 8,
  })), /Conflicting N3/);
});
