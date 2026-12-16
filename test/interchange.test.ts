import assert from 'node:assert/strict';
import { test } from 'node:test';
import pkg from '../package.json' with { type: 'json' };
import { makeZip, readZip, sha256 } from '../src/interchange/archive.ts';
import { pack, unpack } from '../src/interchange/package.ts';
import { recording } from '../src/interchange/measurements.ts';
import { FS, parseRecipe } from '../src/mixer/model.ts';
import { createLab } from '../src/lab/engine.ts';
import { report } from '../src/lab/export.ts';
import { demo } from '../src/studio/gallery.ts';
import { downloadBlob, openProject, saveProject } from '../src/studio/files.ts';
import { active } from '../src/studio/project.ts';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));

test('old studio projects and timeline reports can still replay, including checked excluded maps', () => {
  const project = { active: 1, branches: [demo('score'), demo('blink')] };
  const e = active(project).experiment;
  e.recipe.strips.blink.solo = true;
  e.settings.ica = true;
  e.settings.excluded = [0];
  const saved = { ...JSON.parse(saveProject(project)), app: '0.50.0' };
  const restored = openProject(JSON.stringify(saved));
  assert.equal(saveProject(restored), saveProject(project));
  const score = project.branches[0]!.experiment;
  const legacy = { ...report(score, createLab()(score), 0), app: '0.50.0' };
  assert.deepEqual(active(openProject(JSON.stringify(legacy))).experiment, score);
  assert.throws(() => openProject(JSON.stringify({ ...legacy, app: '0.23.0' })));
  saved.branches[1].mapsA[0][0] += 1;
  assert.throws(() => openProject(JSON.stringify(saved)), /ICA maps/);
});

test('events honor bypass, solo, clip bounds and exact Unicode marker text', () => {
  const row = demo('score');
  const r = row.experiment.recipe;
  r.timeline!.markers.push({ sample: 60 * FS - 1, label: '=α 🧠, "label"' });
  r.strips.blink.solo = true;
  const result = recording(row);
  assert.deepEqual(result.events.filter(e => e.track), [
    { start: 8192, end: 8282, label: 'event/blink', kind: 'event', track: 'blink' },
  ]);
  assert.equal(result.events.at(-1)!.label, '=α 🧠, "label"');
  assert.equal(result.events.at(-1)!.end, 60 * FS);
  r.bypass = true;
  const bypass = recording(row);
  assert.ok(bypass.events.some(e => e.track === 'theta'));
  assert.ok(bypass.events.every(e => e.kind === 'source_clip' || e.kind === 'marker'));
  r.timeline!.markers[0]!.label = '\ud800';
  assert.throws(() => parseRecipe(r), /printable/);
});

test('archive preserves all branches, both complete outputs and the audible contributions only', async () => {
  const row = demo('motion');
  row.b.threshold = 1;
  row.experiment.recipe.strips.pop.solo = true;
  const project = { active: 1, branches: [demo('score'), row] };
  const bytes = await pack(project);
  const entries = readZip(bytes);
  assert.deepEqual([...entries.keys()].filter(k => k.startsWith('sources/')), ['sources/pop.f64']);
  const points = 30 * FS;
  assert.equal(entries.get('outputs/b.f64')!.length, 19 * points * 8);
  const manifest = JSON.parse(text(entries.get('manifest.json')!));
  assert.deepEqual(manifest.sourceTracks, ['pop']);
  assert.equal(manifest.samples, points);
  for (const [key, path] of [['project', 'project.json'], ['signals', 'signals.csv'], ['events', 'events.csv'],
    ['edf', 'recording.edf'], ['set', 'recording.set'], ['a', 'report-a.json'], ['b', 'report-b.json']] as const) {
    const blob = await downloadBlob({ project, kind: key });
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), entries.get(path));
  }
  assert.equal(saveProject(await unpack(bytes)), saveProject(project));
});

test('missing files, changed hashes and inconsistent replay all fail closed even under valid ZIP CRCs', async () => {
  const row = demo('control');
  for (const track of Object.values(row.experiment.recipe.strips)) track.mute = true;
  const project = { active: 0, branches: [row] };
  const files = readZip(await pack(project));
  const manifest = JSON.parse(text(files.get('manifest.json')!));
  const output = files.get('outputs/b.f64')!;
  files.delete('outputs/b.f64');
  await assert.rejects(unpack(makeZip(files)), /inconsistent/);
  output[0] = 1;
  files.set('outputs/b.f64', output);
  await assert.rejects(unpack(makeZip(files)), /inconsistent/);
  const entry = manifest.files.find((x: { path: string }) => x.path === 'outputs/b.f64');
  entry.sha256 = await sha256(output);
  files.set('manifest.json', encode(manifest));
  await assert.rejects(unpack(makeZip(files)), /Replay differs in outputs\/b/);
  files.set('manifest.json', encode({ ...manifest, app: '900.1' }));
  await assert.rejects(unpack(makeZip(files)), /original version/);
  files.set('manifest.json', encode({ ...manifest, replayVersion: 999 }));
  await assert.rejects(unpack(makeZip(files)), /original version/);
});

test('a real patch-version export replays with exact reports and consistent version labels', async () => {
  const row = demo('motion');
  row.experiment.recipe.strips.pop.solo = true;
  const project = { active: 0, branches: [row] };
  const current = pkg.version;
  const sibling = current.replace(/\d+$/, patch => String(Number(patch) + 1));
  // Exercise every writer, including project.json and both reports, in this test process only.
  let bytes: Awaited<ReturnType<typeof pack>>;
  try {
    pkg.version = sibling;
    bytes = await pack(project);
  } finally {
    pkg.version = current;
  }
  const files = readZip(bytes);
  for (const path of ['manifest.json', 'project.json', 'report-a.json', 'report-b.json']) {
    assert.equal(JSON.parse(text(files.get(path)!)).app, sibling, path);
  }
  assert.equal(saveProject(await unpack(bytes)), saveProject(project));

  const manifest = JSON.parse(text(files.get('manifest.json')!));
  files.set('manifest.json', encode({ ...manifest, app: current }));
  await assert.rejects(unpack(makeZip(files)), /inconsistent/);

  // Even a valid hash and CRC cannot substitute a different measurement.
  const path = 'report-b.json';
  const changed = JSON.parse(text(files.get(path)!));
  changed.overall.after += 1;
  const reportBytes = new TextEncoder().encode(JSON.stringify(changed, null, 2));
  files.set(path, reportBytes);
  const entry = manifest.files.find((x: { path: string }) => x.path === path);
  entry.bytes = reportBytes.length;
  entry.sha256 = await sha256(reportBytes);
  files.set('manifest.json', encode(manifest));
  await assert.rejects(unpack(makeZip(files)), /Replay differs in report-b\.json/);
});
