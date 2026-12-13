import assert from 'node:assert/strict';
import test from 'node:test';
import { scalarValue } from '../src/core/registry.ts';
import { buildFullBandOverview } from '../src/ui/fullband.ts';
import { SignalStream } from '../src/ui/stream.ts';

const model = { spectralModel: 'hmc-v3' } as const;
const slowWave = { spectralModel: 'hmc-v4' } as const;
const regional = { spectralModel: 'regional-v5' } as const;
const traveling = { spectralModel: 'traveling-v6' } as const;
const adaptive = { spectralModel: 'adaptive-v7' } as const;
const individual = { spectralModel: 'individual-v8' } as const;
const seed = 80001;

test('both browser views share the selected spectral model at equal duration and reference', () => {
  const state = 'n1';
  const ref = new SignalStream({ seed, state });
  const fit = new SignalStream({ seed, state, ...model });
  const full = buildFullBandOverview({
    state, seed, durationS: scalarValue('display_buffer_s'), reference: 'as-generated', compose: model,
  });
  assert.equal(ref.truth.spectralModel, undefined);
  assert.equal(fit.truth.spectralModel, 'hmc-v3');
  assert.ok(fit.channels[0]!.some((v, i) => v !== ref.channels[0]![i]));
  assert.deepEqual(fit.ecg, ref.ecg);
  assert.deepEqual(fit.respirationBelt, ref.respirationBelt);
  assert.deepEqual(full.raw, fit.channels.slice(0, full.labels.length));
});

test('sleep selection survives a clinical segment rollover and cannot modify wake', () => {
  const fit = new SignalStream({ seed, state: 'rem', ...model });
  fit.advance(fit.segmentSeconds + 1);
  assert.equal(fit.previous?.truth.spectralModel, 'hmc-v3');
  assert.equal(fit.truth.spectralModel, 'hmc-v3');
  for (const state of ['wake_ec', 'wake_eo'] as const) {
    const reference = new SignalStream({ seed, state });
    for (const selection of [model, slowWave, regional, traveling, adaptive, individual]) {
      fit.reset({ state, ...selection });
      assert.equal(fit.truth.spectralModel, undefined);
      assert.deepEqual(fit.channels, reference.channels);
    }
  }
});

test('the N3 comparison changes EEG without changing matched cardiac and respiratory history', () => {
  const state = 'n3';
  const v3 = new SignalStream({ seed, state, ...model });
  const v4 = new SignalStream({ seed, state, ...slowWave });
  const full = buildFullBandOverview({
    state, seed, durationS: v4.segmentSeconds, reference: 'as-generated', compose: slowWave,
  });
  assert.deepEqual(full.raw, v4.channels.slice(0, full.labels.length));
  for (const dt of [0, v4.segmentSeconds + 5]) {
    v3.advance(dt);
    v4.advance(dt);
    assert.equal(v4.truth.spectralModel, 'hmc-v4');
    assert.ok(v4.channels[0]!.some((v, i) => v !== v3.channels[0]![i]));
    assert.deepEqual(v3.ecg, v4.ecg);
    assert.deepEqual(v3.respirationBelt, v4.respirationBelt);
    assert.deepEqual(v3.respirationPhase, v4.respirationPhase);
  }
  assert.equal(v4.previous?.truth.spectralModel, 'hmc-v4');
});

test('regional participant traits persist across display segments and match the continuous view', () => {
  const state = 'n3';
  const compose = { ...regional, participantSeed: 0 };
  const participant = new SignalStream({ seed, state, ...compose });
  const prototype = new SignalStream({ seed, state, ...regional });
  const original = participant.truth.regionalModel;
  assert.equal(original?.participantSeed, 0);
  assert.equal(prototype.truth.regionalModel?.participantSeed, null);
  const full = buildFullBandOverview({
    state, seed, durationS: participant.segmentSeconds, reference: 'as-generated', compose,
  });
  assert.deepEqual(full.raw, participant.channels.slice(0, full.labels.length));
  for (const dt of [0, participant.segmentSeconds + 3]) {
    participant.advance(dt);
    prototype.advance(dt);
    assert.equal(participant.truth.spectralModel, regional.spectralModel);
    assert.deepEqual(participant.truth.regionalModel, original);
    assert.ok(participant.channels.some((ch, i) => ch.some((x, j) => x !== prototype.channels[i]![j])));
    assert.deepEqual(participant.ecg, prototype.ecg);
    assert.deepEqual(participant.respirationBelt, prototype.respirationBelt);
  }
  assert.equal(participant.previous?.truth.spectralModel, regional.spectralModel);
  participant.reset({ seed: seed + 1 });
  assert.deepEqual(participant.truth.regionalModel, original);
  participant.reset(slowWave);
  assert.equal(participant.truth.spectralModel, slowWave.spectralModel);
  assert.equal(participant.truth.regionalModel, undefined);
  assert.deepEqual(participant.channels, new SignalStream({ seed: seed + 1, state, ...slowWave }).channels);
});

test('switching regional models preserves a participant through resets, rollover and continuous generation', () => {
  const state = 'n3';
  const participantSeed = 0;
  const live = new SignalStream({ seed, state, ...regional, participantSeed });
  const traits = live.truth.regionalModel?.traits;
  const original = live.channels;
  for (const selection of [traveling, adaptive, individual]) {
    live.reset(selection);
    assert.equal(live.truth.spectralModel, selection.spectralModel);
    assert.equal(live.truth.regionalModel?.participantSeed, participantSeed);
    assert.deepEqual(live.truth.regionalModel?.traits, traits);
    const sigma = live.truth.adaptiveModel?.sigmaGain;
    const gains = live.truth.individualModel;
    if (selection.spectralModel === 'adaptive-v7') assert.ok(sigma !== undefined && sigma > 0 && sigma !== 1);
    else if (selection.spectralModel === 'individual-v8') {
      assert.equal(sigma, 1);
      assert.ok(gains && gains.frontalGain > 0 && gains.posteriorGain > 0);
    }
    else assert.equal(sigma, undefined);
    if (selection.spectralModel !== 'individual-v8') assert.equal(gains, undefined);
    assert.ok(live.channels.some((ch, i) => ch.some((x, j) => x !== original[i]![j])));
    const full = buildFullBandOverview({
      state, seed, durationS: live.segmentSeconds, reference: 'as-generated',
      compose: { ...selection, participantSeed },
    });
    assert.deepEqual(full.raw, live.channels.slice(0, full.labels.length));
    live.advance(live.segmentSeconds + 1);
    assert.equal(live.truth.spectralModel, selection.spectralModel);
    assert.deepEqual(live.truth.regionalModel?.traits, traits);
    assert.equal(live.truth.adaptiveModel?.sigmaGain, sigma);
    assert.deepEqual(live.truth.individualModel, gains);
  }
  live.reset(regional);
  assert.equal(live.truth.adaptiveModel, undefined);
  assert.deepEqual(live.channels, original);
  const baseline = new SignalStream({ seed, state, ...model });
  for (const selection of [traveling, adaptive, individual]) {
    live.reset({ ...selection, participantSeed });
    live.reset(model);
    assert.equal(live.truth.regionalModel, undefined);
    assert.equal(live.truth.adaptiveModel, undefined);
    assert.equal(live.truth.individualModel, undefined);
    assert.deepEqual(live.channels, baseline.channels);
  }
});
