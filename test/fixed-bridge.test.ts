import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareFixed, type ComparisonSpec } from '../src/analysis/fixed-comparison.ts';
import { applyReference, REFERENCE_LABEL, type ReferenceMode } from '../src/analysis/referencing.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { releasedOptions } from '../src/core/release.ts';
import { createMixer } from '../src/mixer/engine.ts';
import { FS } from '../src/mixer/model.ts';
import { comparisonReport, recordingIdentity, type FixedRecipe } from '../src/ui/fixed-export.ts';
import { editableFixed } from '../src/ui/fixed-bridge.ts';

const spec: ComparisonSpec = {
  channel: 'Fz', reference: 'average', highpassA: 0.1, highpassB: 0.5,
  start: 10 * FS, end: 100 * FS,
};

async function generate(recipe: FixedRecipe) {
  const raw = composeState(recipe.seed, recipe.state, recipe.durationS * FS, FS, releasedOptions(recipe.compose));
  const id = await recordingIdentity(raw, recipe);
  const report = await comparisonReport(id, spec, compareFixed(raw, spec));
  return { raw, report };
}

test('Fixed hands off the exact full multichannel recording under each display reference', async () => {
  // Inactive mains frequency is a UI value only and has no effect on this EEG.
  const { raw, report } = await generate({
    seed: 47, state: 'n2', durationS: 120, compose: { lineNoise: false, lineFreqHz: 50 },
  });
  const render = createMixer();
  for (const reference of Object.keys(REFERENCE_LABEL) as ReferenceMode[]) {
    const settings = { ...spec, reference };
    const next = await comparisonReport(report.recording, settings, compareFixed(raw, settings));
    const editable = editableFixed(next);
    assert.ok(editable);
    assert.equal(editable.reference, reference);
    assert.equal(editable.timeline!.seconds, 120);
    const actual = render(editable, 'spindles');
    assert.equal(actual.neutral, true);
    const original = applyReference(raw.channels, reference).channels;
    assert.equal(actual.mix.length, 19);
    for (const [channel, row] of actual.mix.entries()) {
      assert.equal(row.length, 120 * FS);
      assert.ok(Buffer.from(row.buffer).equals(Buffer.from(original[channel]!.buffer)), reference);
    }
  }
  const stale = structuredClone(report);
  stale.recording.fingerprint.implementationSha256 = '0'.repeat(64);
  assert.equal(editableFixed(stale), undefined);
});

test('Fixed never silently approximates unsupported mechanisms, models or recording lengths', async () => {
  for (const variation of [
    { compose: { movementArtifact: false } },
    { compose: { spectralModel: 'hmc-v4' as const } },
    { durationS: 300 },
  ]) {
    const { report } = await generate({ state: 'n3', seed: 19, durationS: 120, ...variation });
    assert.equal(editableFixed(report), undefined);
  }
});
