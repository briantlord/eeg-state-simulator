import assert from 'node:assert/strict';
import test from 'node:test';
import { composeState } from '../src/core/generators/compose.ts';
import { releasedOptions } from '../src/core/release.ts';
import { resolveSpectrum } from '../src/core/spectrum.ts';
import { provisionalValue } from '../src/core/registry.ts';

test('empirical spectra recover the frozen coefficients without changing injections or auxiliary lanes', () => {
  for (const state of ['n1','n2','n3','rem'] as const) {
    const recipe = resolveSpectrum(state, 'hmc-v3')!;
    const baseline = composeState(91, state, 7680, 256, releasedOptions());
    const variant = composeState(91, state, 7680, 256, releasedOptions({spectralModel:'hmc-v3'}));
    assert.deepEqual(variant.events, baseline.events);
    assert.equal(variant.truth.graphoelementGain, baseline.truth.graphoelementGain);
    assert.deepEqual(variant.ecg, baseline.ecg);
    assert.deepEqual(variant.respirationPhase, baseline.respirationPhase);
    assert.equal(variant.truth.chi, recipe.chi);
    assert.equal(variant.truth.knee, recipe.k);
    assert.equal(variant.truth.aperiodicComponents[1]?.rmsFraction, recipe.fastFraction);
    const scale = state === 'n3' ? provisionalValue('background_gain_n3') : 1;
    assert.ok(Math.abs(variant.truth.backgroundRmsUv -
        baseline.truth.backgroundRmsUv * scale * recipe.backgroundScale) < 1e-10);
    for (const [i, osc] of variant.truth.oscillations.entries()) {
      assert.equal(osc.rmsUv, baseline.truth.oscillations[i]!.rmsUv * recipe.rhythms[osc.generator]!);
    }
    assert.ok(variant.channels.every(row => row.every(Number.isFinite)));
    assert.notDeepEqual(variant.channels[0],baseline.channels[0]);
  }
});

test('a research override cannot claim the locked model identity', () => {
  const r = resolveSpectrum('n1','hmc-v3')!;
  assert.throws(() => resolveSpectrum('n1', 'hmc-v3', r), /conflicting/);
  assert.throws(() => resolveSpectrum('wake_ec', undefined, r), /wake/);
  assert.throws(() => resolveSpectrum('n1', undefined, {...r, k: NaN}), /Invalid/);
  assert.throws(() => resolveSpectrum('n1', undefined, {...r, fastFraction: 1}), /Invalid/);
});
