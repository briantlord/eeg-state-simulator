import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeState } from '../src/core/generators/compose.ts';
import { releasedOptions } from '../src/core/release.ts';
import { applyReference } from '../src/analysis/referencing.ts';
import { createMixer } from '../src/mixer/engine.ts';
import { automate } from '../src/mixer/automation.ts';
import { eventCsv } from '../src/mixer/artifacts/events.ts';
import { ARTIFACTS, durationOf, FS, N, parseRecipe, preset, samplesOf, timedEvent,
  type Clip, type SourceId } from '../src/mixer/model.ts';

const fresh = () => preset('wake_ec', 20260728, 'linked-mastoid');
const clip = (track: SourceId, start: number, end: number): Clip =>
  ({ track, start, end, from: 1, to: 1, fade: 0 });

test('old presets stay exact and timeline imports enforce sample, label, gain and frequency boundaries', () => {
  const base = fresh();
  assert.deepEqual(parseRecipe(base), base);
  assert.equal(durationOf(base), 30);
  assert.equal(samplesOf(base), N);
  const a = clip('alpha', N, N + FS);
  const b = clip('alpha', a.end, 2 * N);
  const marker = { sample: N, label: 'Epoch 2' };
  const timeline = { seconds: 60, clips: [b, a, clip('blink', N, N + FS)], markers: [marker] };
  const read = (changes: object) => parseRecipe({ ...base, timeline: { ...timeline, ...changes } });
  assert.deepEqual(read({}).timeline, timeline);
  assert.equal(samplesOf(read({})), 2 * N);
  for (const wrong of [
    { seconds: 600 }, { seconds: 30 }, { seconds: '60' }, { clips: 'x' }, { clips: [a, a] },
    { clips: [b, { ...a, end: b.start + 1 }] }, { clips: Array(129).fill(a) }, { markers: [marker, marker] },
    { markers: [{ ...marker, sample: 2 * N }] }, { markers: [{ ...marker, label: 'a\nb' }] },
    { markers: [{ ...marker, label: 'x'.repeat(65) }] }, { markers: null },
  ]) assert.throws(() => read(wrong));
  for (const changes of [
    { start: -1 }, { end: N }, { end: N + 0.5 }, { fade: FS / 2 + 1 }, { from: 3.01 },
    { to: NaN }, { hzFrom: 9 }, { hzFrom: 8, hzTo: 25 }, { track: 'blink', hzFrom: 9, hzTo: 9 },
    { track: 'blink', end: N + 10 }, { track: 'wat' }, { bad: true },
  ]) assert.throws(() => read({ clips: [{ ...a, ...changes }] }));
});

test('gain, raised-cosine fades and integrated frequency ramps use exact sample bounds', () => {
  const length = 8 * FS;
  const carrier = Float64Array.from({ length }, (_, i) => Math.cos(2 * Math.PI * 10 * i / FS));
  const whole = clip('alpha', 0, length);
  const ramp = { ...whole, hzFrom: 8, hzTo: 13 };
  const [shifted] = automate([carrier], [ramp], 10);
  for (let i = 0; i < length; i++) {
    const phase = 2 * Math.PI * (8 * i + (13 - 8) * i * i / (2 * (length - 1))) / FS;
    assert.ok(Math.abs(shifted![i]! - Math.cos(phase)) < 1e-10);
  }
  const pair = [{ ...clip('alpha', 0, 479), hzFrom: 11, hzTo: 11 },
    { ...clip('alpha', 479, length), hzFrom: 11, hzTo: 11 }];
  const [joined] = automate([carrier], pair, 10);
  const [full] = automate([carrier], [{ ...whole, hzFrom: 11, hzTo: 11 }], 10);
  assert.deepEqual(joined, full);
  const patch = { ...clip('alpha', 10, 31), from: 1, to: 2, fade: 4 };
  const [output] = automate([new Float64Array(length).fill(1)], [patch]);
  assert.equal(output![9], 0);
  assert.equal(output![10], 0);
  assert.ok(Math.abs(output![12]! - 0.55) < 1e-12);
  assert.equal(output![20], 1.5);
  assert.equal(output![30], 0);
  assert.equal(output![31], 0);
});

test('longer recordings match native Reference, cache by duration, and apply late edits before referencing', () => {
  const r = fresh();
  const render = createMixer();
  r.strips.mains.mute = false;
  const initial = render(r, 'mains');
  r.timeline = { seconds: 60, clips: [], markers: [] };
  const next = render(r, 'mains');
  assert.equal(next.source[0]!.length, 2 * N);
  assert.ok(next.source[0]!.subarray(N).some(Boolean));
  r.strips.mains.mute = true;
  const unedited = render(r, 'alpha');
  const native = composeState(r.seed, r.state, 2 * N, FS, releasedOptions());
  assert.deepEqual(unedited.mix, applyReference(native.channels, r.reference).channels);
  const c = clip('alpha', N + 99, N + 355);
  c.from = c.to = 0.5;
  r.timeline.clips = [c];
  r.strips.alpha.solo = true;
  const edited = render(r, 'alpha');
  assert.equal(edited.neutral, false);
  for (const [i, row] of edited.mix.entries()) {
    for (let j = 0; j < row.length; j++) {
      const expected = j >= c.start && j < c.end ? unedited.source[i]![j]! / 2 : 0;
      assert.ok(Math.abs(row[j]! - expected) < 1e-12);
    }
  }
  assert.deepEqual(render(parseRecipe({ ...fresh(), strips: { ...fresh().strips,
    mains: { ...fresh().strips.mains, mute: false } } }), 'mains').mix, initial.mix);
});

test('placed bursts replace the entire random train, clip continuous sources and preserve clean bypass', () => {
  const r = fresh(), render = createMixer();
  const start = 114 * FS, end = 119 * FS;
  r.timeline = { seconds: 120, clips: [], markers: [{ sample: end, label: '=A1,"ok"' }] };
  const initial = render(r, 'alpha');
  assert.equal(initial.mix[0]!.length, 4 * N);
  for (const track of ARTIFACTS) {
    const c = clip(track, start, end);
    r.timeline.clips.push(c);
    r.strips[track].mute = false;
    const { source, artifact } = render(r, track);
    assert.deepEqual(artifact?.coverage, [{ start, end }]);
    if (track !== 'ecg') assert.deepEqual(artifact?.spans, [{ start, end }]);
    else assert.ok(artifact.spans.length && artifact.spans.every(s => s.start >= start && s.end <= end));
    assert.ok(source.some(row => row.subarray(start, end).some(Boolean)), track);
    for (const row of source) {
      assert.ok(row.every(Number.isFinite), track);
      assert.ok(!row.subarray(0, start).some(Boolean), track);
      assert.ok(!row.subarray(end).some(Boolean), track);
    }
    if (timedEvent(track)) {
      // A single manually placed event moves rigidly without re-rolling its carrier.
      c.start -= FS;
      c.end -= FS;
      const { source: shifted } = render(r, track);
      for (const [i, row] of source.entries()) {
        assert.deepEqual(shifted[i]!.slice(c.start, c.end), row.slice(start, end));
      }
      c.start = start;
      c.end = end;
    }
  }
  const actual = render(r, 'ecg');
  assert.deepEqual(actual.markers, r.timeline.markers);
  for (const [i, row] of actual.mix.entries()) {
    assert.deepEqual(row.slice(0, start), initial.mix[i]!.slice(0, start));
    assert.deepEqual(row.slice(end), initial.mix[i]!.slice(end));
  }
  const csv = eventCsv(r, actual);
  assert.ok(csv.includes(`blink,event,field,${start},${end},114,119`));
  assert.ok(csv.includes(`ecg,continuous,field,${start},${end},114,119`));
  assert.ok(csv.includes(`,marker,,${end},${end + 1},119,`));
  assert.ok(csv.includes(`"'=A1,""ok"""`));
  r.bypass = true;
  const clean = render(r, 'alpha');
  assert.deepEqual(clean.mix, initial.mix);
  assert.deepEqual(clean.annotations, []);
  assert.ok(!eventCsv(r, clean).includes(',event,'));
});
