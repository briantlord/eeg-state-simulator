import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releasedOptions } from '../src/core/release.ts';
import type { FullBandOptions } from '../src/ui/fullband.ts';
import { recordingKey } from '../src/ui/recording-key.ts';

const base: FullBandOptions = { seed: 0, state: 'n3', durationS: 300, reference: 'average' };
type Options = NonNullable<FullBandOptions['compose']>;
const key = (compose: Options) => recordingKey({ ...base, compose });

test('recording identity follows the samples and all released signal controls', () => {
  const initial = recordingKey(base);
  assert.equal(initial, key(releasedOptions()));
  assert.equal(initial, recordingKey({ ...base, reference: 'laplacian' }));
  assert.equal(initial, key({ lineNoise: false, lineFreqHz: 50 }));
  assert.notEqual(key({ lineNoise: true, lineFreqHz: 50 }), key({ lineNoise: true, lineFreqHz: 60 }));
  assert.notEqual(initial, recordingKey({ ...base, seed: 1 }));
  assert.notEqual(initial, recordingKey({ ...base, durationS: 600 }));
  assert.notEqual(initial, recordingKey({ ...base, state: 'n2' }));
  const changes: Options[] = [
    { respirationMode: 'regular' }, { movementArtifact: false }, { lineNoise: true },
    { infraSlowCortical: false }, { infraSlowModulation: false }, { snrDb: releasedOptions().snrDb! + 1 },
    { amplitudeModulation: false }, { chiModulation: false }, { eventRespirationCoupling: false },
  ];
  for (const change of changes) assert.notEqual(initial, key(change), JSON.stringify(change));
});

test('only equivalent fitted choices share keys, participant zero differs from the prototype', () => {
  const fits = ['hmc-v3', 'hmc-v4', 'regional-v5', 'traveling-v6', 'adaptive-v7', 'individual-v8'] as const;
  assert.equal(new Set([key({}), ...fits.map(spectralModel => key({ spectralModel }))]).size, 7);
  for (const state of ['n1', 'n2', 'rem', 'wake_ec', 'wake_eo'] as const) {
    const keys = fits.map(spectralModel => recordingKey({ ...base, state, compose: { spectralModel } }));
    assert.equal(new Set(keys).size, 1);
    assert.equal(keys[0] === recordingKey({ ...base, state }), state.startsWith('wake'));
  }
  const spectralModel = 'individual-v8';
  assert.notEqual(key({ spectralModel }), key({ spectralModel, participantSeed: 0 }));
  assert.notEqual(key({ spectralModel, participantSeed: 0 }), key({ spectralModel, participantSeed: 1 }));
  assert.throws(() => key({ participantSeed: 0 }));
  assert.throws(() => key({ spectralModel, participantSeed: -1 }));
  assert.throws(() => recordingKey({ ...base, seed: NaN }));
  assert.throws(() => recordingKey({ ...base, durationS: 0 }));
});
