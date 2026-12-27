import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { createLab } from '../src/lab/engine.ts';
import { readLabFile, report, sameExclusions, traceCsv } from '../src/lab/export.ts';
import { example, experiment } from '../src/lab/model.ts';
import { FS, IDS, N, preset } from '../src/mixer/model.ts';

const decode = (value: unknown) => readLabFile(JSON.stringify(value));

test('trace CSV retains sample times and input voltages, leaving only rejected outputs blank', () => {
  const e = example('motion');
  e.settings.filters.lowpass = 40;
  const data = createLab()(e);
  const channel = CHANNELS.indexOf('T3');
  const rows = traceCsv(data, channel).split('\n');
  assert.equal(rows.shift(), 'sample,time_s,channel,rejected,target_uV,contaminated_uV,processed_uV,error_uV,residual_uV,target_distortion_uV,neural_change_uV');
  assert.equal(rows.pop(), '');
  assert.equal(rows.length, N);
  assert.ok(data.retained > 0 && data.retained < N);
  const outputs = [data.processed, data.error, data.residual, data.distortion, data.neuralChange];
  let retained = 0;
  for (const [i, row] of rows.entries()) {
    const fields = row.split(',');
    assert.deepEqual(fields.slice(0, 6), [
      String(i), String(i / FS), 'T3', String(data.rejected[i]),
      String(data.target[channel]![i]), String(data.contaminated[channel]![i]),
    ]);
    if (data.rejected[i]) {
      assert.deepEqual(fields.slice(6), ['', '', '', '', '']);
    } else {
      retained++;
      assert.deepEqual(fields.slice(6), outputs.map(signals => String(signals[channel]![i])));
    }
  }
  assert.equal(retained, data.retained);
});

test('lab report restores only settings, lead and fitted exclusion maps, never imported scores', () => {
  const e = example('blink');
  e.settings.ica = true;
  e.settings.excluded = [0, 2];
  const run = createLab();
  const result = run(e);
  const channel = CHANNELS.indexOf('O2');
  const file = report(e, result, channel);
  assert.equal(file.schema, 'eeg-lab-report-v1');
  assert.equal(file.fsHz, FS);
  assert.equal(file.sampleCount, N);
  assert.equal(file.retained, result.retained);
  assert.equal(file.lead, 'O2');
  assert.deepEqual(file.overall, result.overall);
  assert.deepEqual(file.channels, CHANNELS.map((lead, c) => ({ lead, ...result.scores[c] })));
  const maps = [0, 2].map(i => Array.from(result.components[i]!.map));
  assert.deepEqual(file.excludedMaps, maps);
  const imported = decode({ ...file, retained: -1, overall: { before: 999 }, channels: [] });
  assert.deepEqual(imported, { experiment: e, lead: channel, maps });
  assert.ok(sameExclusions(imported, run(imported.experiment)));
  assert.equal(sameExclusions(imported, { ...result, components: [] }), false);
  assert.equal(sameExclusions(decode({ ...file, excludedMaps: [...maps].reverse() }), result), false);
  const changed = structuredClone(maps);
  changed[1]![0] = changed[1]![0]! + 1e-9;
  assert.equal(sameExclusions(decode({ ...file, excludedMaps: changed }), result), false);
  assert.throws(() => decode(e), /original lab report/);
  for (const edit of [
    { app: 'wrong' }, { generator: 'wrong' }, { lead: 'A1' }, { lead: 0 }, { experiment: null },
    { excludedMaps: [] }, { excludedMaps: [maps[0]] }, { excludedMaps: null },
    { excludedMaps: [maps[0]!.slice(1), maps[1]] },
    { excludedMaps: [maps[0], maps[1]!.map(() => '0')] },
    { excludedMaps: [maps[0], maps[1]!.map(() => null)] },
  ]) assert.throws(() => decode({ ...file, ...edit }));
});

test('lab accepts v1 and v2 mixer presets and standalone experiments without exclusions', () => {
  const recipe = preset('n3', 572, 'contralateral');
  recipe.strips.delta.params.delay = -45;
  const legacy = {
    schema: 'eeg-source-mixer-v1', state: recipe.state, seed: recipe.seed, reference: recipe.reference,
    strips: Object.fromEntries(IDS.map(id => [id, recipe.strips[id]])),
  };
  assert.deepEqual(decode(legacy), { experiment: experiment(recipe), lead: 0, maps: [] });
  recipe.artifactSeed = 8;
  recipe.strips.contact.mute = false;
  assert.deepEqual(decode(recipe), { experiment: experiment(recipe), lead: 0, maps: [] });
  const e = experiment(recipe);
  e.settings.threshold = 85;
  e.settings.target = 'neural';
  e.settings.ica = true;
  assert.deepEqual(decode(e), { experiment: e, lead: 0, maps: [] });
  assert.throws(() => readLabFile('{'));
  assert.throws(() => decode({ ...legacy, artifactSeed: 4 }));
  assert.throws(() => decode({ ...recipe, schema: 'unknown' }));
});
