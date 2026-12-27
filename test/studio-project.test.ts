import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHANNELS } from '../src/core/generators/projection.ts';
import { createLab } from '../src/lab/engine.ts';
import { report } from '../src/lab/export.ts';
import { createMixer } from '../src/mixer/engine.ts';
import { FS } from '../src/mixer/model.ts';
import { openProject, saveProject, signalsCsv } from '../src/studio/files.ts';
import { demo } from '../src/studio/gallery.ts';
import { active, compose, duplicate, history, MAX_BRANCHES, NAME_LENGTH, removeBranch, start } from '../src/studio/project.ts';

test('studio history groups slider gestures, isolates snapshots and discards redo after an edit', () => {
  const p = start(demo('score').experiment.recipe);
  const h = history(p);
  const initial = h.current();
  active(p).experiment.recipe.timeline!.clips.length = 0;
  active(h.snapshot()).b.filters.lowpass = 15;
  h.current().name = 'External edit';
  assert.deepEqual(h.current(), initial);
  assert.equal(h.commit(h.snapshot()), false);
  assert.equal(h.canUndo, false);
  const slider = {};
  for (const threshold of [25, 50, 75]) h.edit(row => { row.b.threshold = threshold; }, slider);
  h.edit(row => { row.name = 'Changed'; });
  h.undo();
  assert.equal(h.current().b.threshold, 75);
  h.undo();
  assert.deepEqual(h.current(), initial);
  assert.equal(h.canUndo, false);
  h.redo();
  assert.equal(h.current().b.threshold, 75);
  assert.equal(h.canRedo, true);
  h.edit(row => { row.b.threshold = 100; }, slider);
  assert.equal(h.canRedo, false);
  h.undo();
  assert.equal(h.current().b.threshold, 75);
  h.redo();
  assert.equal(h.current().b.threshold, 100);
});

test('duplicate creates an independent branch whose changes and creation can both be undone', () => {
  const initial = demo('score');
  initial.name = 'x'.repeat(NAME_LENGTH);
  const h = history({ active: 0, branches: [initial] });
  const next = h.snapshot();
  duplicate(next);
  assert.equal(next.active, 1);
  assert.equal(active(next).name.length, NAME_LENGTH);
  assert.notEqual(active(next).name, initial.name);
  h.commit(next);
  h.edit(row => {
    row.experiment.recipe.timeline!.markers.length = 0;
    row.b.filters.lowpass = 40;
  });
  h.select(0);
  assert.deepEqual(h.current(), initial);
  assert.throws(() => h.select(2));
  assert.throws(() => h.select(0.5));
  h.select(1);
  const changed = h.snapshot();
  h.undo();
  assert.deepEqual(h.snapshot(), next);
  h.undo();
  assert.deepEqual(h.snapshot(), { active: 0, branches: [initial] });
  h.redo();
  h.redo();
  assert.deepEqual(h.snapshot(), changed);
  while (next.branches.length < MAX_BRANCHES) duplicate(next);
  assert.throws(() => duplicate(next));
  assert.equal(next.branches.length, MAX_BRANCHES);
});

test('removeBranch deletes the active branch, clamps index, refuses the last branch, and supports undo', () => {
  const first = demo('score');
  const second = demo('blink');
  const h = history({ active: 1, branches: [first, second] });
  const next = h.snapshot();
  removeBranch(next);
  assert.equal(next.branches.length, 1);
  assert.equal(next.active, 0);
  assert.deepEqual(active(next), first);
  assert.throws(() => removeBranch(next), /only branch/);
  h.commit(next);
  assert.equal(h.snapshot().branches.length, 1);
  h.undo();
  assert.equal(h.snapshot().branches.length, 2);
  assert.equal(h.snapshot().active, 1);
  assert.deepEqual(h.current(), second);
});

test('composer preserves both ICA selections for markers alone and clears them on any signal edit', () => {
  const row = demo('blink');
  const a = row.experiment.settings;
  a.ica = row.b.ica = true;
  a.excluded = [0];
  row.b.excluded = [1];
  row.b.filters.highpass = 1;
  const recipe = structuredClone(row.experiment.recipe);
  recipe.timeline = { seconds: 30, clips: [], markers: [{ sample: 27, label: 'New marker' }] };
  assert.equal(compose(row, recipe), false);
  recipe.timeline.markers[0]!.sample = 525;
  assert.equal(row.experiment.recipe.timeline!.markers[0]!.sample, 27);
  assert.equal(compose(row, recipe), false);
  assert.deepEqual(a.excluded, [0]);
  assert.deepEqual(row.b.excluded, [1]);
  const edits = [
    { reference: 'average' as const }, { state: 'wake_eo' as const },
    { seed: recipe.seed + 1 }, { artifactSeed: recipe.artifactSeed + 1 },
    { timeline: { ...recipe.timeline, seconds: 60 } },
    { timeline: { ...recipe.timeline, clips: [{ track: 'blink' as const, start: 0, end: FS, from: 1, to: 1, fade: 0 }] } },
  ];
  for (const change of edits) {
    const edited = structuredClone(row);
    assert.equal(compose(edited, { ...recipe, ...change }), true);
    assert.deepEqual(edited.experiment.settings, { ...a, excluded: [] });
    assert.deepEqual(edited.b, { ...row.b, excluded: [] });
  }
  a.excluded = [];
  assert.equal(compose(row, { ...recipe, bypass: true }), true);
  assert.deepEqual(row.b.excluded, []);
});

test('project round-trip preserves the selected branch, long score, independent A/B fits and exclusions', () => {
  const row = demo('blink');
  const a = row.experiment.settings;
  // A single isolated blink has rank one. Change its filter in B to require a separate fit.
  row.experiment.recipe.strips.blink.solo = true;
  a.ica = row.b.ica = true;
  a.excluded = [0];
  row.b.excluded = [0];
  row.b.filters.highpass = 1;
  a.target = row.b.target = 'neural';
  row.b.threshold = 40;
  const project = { active: 1, branches: [demo('score'), row, demo('spindle')] };
  const text = saveProject(project);
  const file = JSON.parse(text);
  assert.notDeepEqual(file.branches[1].mapsA, file.branches[1].mapsB);
  const restored = openProject(text);
  assert.equal(restored.active, project.active);
  assert.deepEqual(restored.branches, project.branches.map(b => ({ ...b, origin: 'file' })));
  for (const key of ['mapsA', 'mapsB']) {
    const bad = JSON.parse(text);
    bad.active = 0; // An inactive branch must still be validated.
    bad.branches[1][key][0][0] += 0.5;
    assert.throws(() => openProject(JSON.stringify(bad)), /ICA maps differ/);
  }
});

test('project import rejects incompatible versions, invalid branches and mismatched comparison targets', () => {
  const saved = JSON.parse(saveProject({ active: 0, branches: [demo('control')] }));
  const branch = saved.branches[0];
  for (const changes of [
    { app: '99.99.99' }, { replayVersion: 999 }, { generator: 'other' }, { fsHz: 125 }, { active: 0.5 },
    { active: -1 }, { active: 1 }, { branches: [] }, { branches: Array(MAX_BRANCHES + 1).fill(branch) },
    { branches: [{ ...branch, name: '  ' }] }, { branches: [{ ...branch, name: 'x'.repeat(NAME_LENGTH + 1) }] },
    { branches: [{ ...branch, b: { ...branch.b, target: 'neural' } }] },
    { branches: [{ ...branch, b: { ...branch.b, threshold: -1 } }] },
    { branches: [{ ...branch, mapsB: [[1]] }] },
  ]) assert.throws(() => openProject(JSON.stringify({ ...saved, ...changes })));
  // Patch bumps within the same minor series and replayVersion open cleanly.
  const patchSibling = openProject(JSON.stringify({ ...saved, app: '1.1.9' }));
  assert.equal(patchSibling.branches.length, 1);
});

test('preset and 0.23 lab imports preserve input and reject a mismatched ICA direction', () => {
  const e = demo('blink').experiment;
  const plain = openProject(JSON.stringify(e.recipe));
  assert.deepEqual(active(plain).experiment.recipe, e.recipe);
  e.recipe.strips.blink.solo = true;
  e.settings.ica = true;
  e.settings.excluded = [0];
  const archived = { ...report(e, createLab()(e), 0), app: '0.23.0' };
  const restored = openProject(JSON.stringify(archived));
  assert.deepEqual(active(restored).experiment, e);
  archived.excludedMaps[0]![0] = 99999;
  assert.throws(() => openProject(JSON.stringify(archived)), /ICA maps differ/);
});

test('studio CSV preserves all 19 channels over 60 s with independently verified masks and gaps', () => {
  const row = demo('score');
  const { recipe, settings: a } = row.experiment;
  // No filtering or ICA. Retained outputs must be the original mixed samples.
  a.threshold = 90;
  a.padMs = 100;
  row.b.threshold = 50;
  row.b.padMs = 0;
  const lines = signalsCsv(row).trimEnd().split('\n');
  assert.equal(lines.length, 60 * FS + 1);
  assert.deepEqual(lines[0]!.split(','), ['sample', 'time_s', 'rejected_a', 'rejected_b',
    ...['neural', 'underlying', 'mix', 'a', 'b'].flatMap(k => CHANNELS.map(ch => `${k}_${ch}_uV`))]);

  // Rebuild the three references directly with the mixer, without lab scoring.
  const render = createMixer();
  const mix = render(recipe, 'alpha').mix;
  const clean = structuredClone(recipe);
  clean.bypass = true;
  const underlying = render(clean, 'alpha').mix;
  clean.strips.recording.mute = true;
  const neural = render(clean, 'alpha').mix;
  const peak = mix[0]!.map((_, i) => Math.max(...mix.map(ch => Math.abs(ch[i]!))));
  const pad = Math.round(a.padMs * FS / 1000);
  let rejectedA = 0, rejectedB = 0, disagree = 0;
  for (let i = 0; i < peak.length; i++) {
    const fields = lines[i + 1]!.split(',');
    const maskA = peak.subarray(Math.max(0, i - pad), i + pad + 1).some(x => x > a.threshold);
    const maskB = peak[i]! > row.b.threshold;
    rejectedA += Number(maskA);
    rejectedB += Number(maskB);
    disagree += Number(maskA !== maskB);
    assert.equal(fields.length, 4 + 5 * CHANNELS.length);
    assert.deepEqual(fields.slice(0, 4), [String(i), String(i / FS), String(+maskA), String(+maskB)]);
    let offset = 4;
    for (const layer of [neural, underlying, mix, maskA ? null : mix, maskB ? null : mix]) {
      for (let ch = 0; ch < CHANNELS.length; ch++) {
        const field = fields[offset++]!;
        if (layer === null) assert.equal(field, '');
        else {
          assert.notEqual(field, '');
          assert.equal(Number(field), layer[ch]![i]);
        }
      }
    }
  }
  assert.ok(rejectedA > 0 && rejectedB > 0 && disagree > 0);
  assert.ok(rejectedA < peak.length && rejectedB < peak.length);
});
