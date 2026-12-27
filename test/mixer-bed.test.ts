import assert from 'node:assert/strict';
import test from 'node:test';
import { provisionalValue } from '../src/core/registry.ts';
import { STATE_IDS } from '../src/core/types/state.ts';
import { background, infra } from '../src/mixer/bed.ts';
import { backgroundDefaults, FS, N, blank, type Signals } from '../src/mixer/model.ts';

function norm(field: Signals): number {
  let sum = 0;
  for (const row of field) for (const v of row) sum += v * v;
  return Math.sqrt(sum);
}

function tone(hz: number, phase = 0, scale = 1) {
  return Float64Array.from({ length: N }, (_, i) => scale * Math.cos(2 * Math.PI * hz * i / FS + phase));
}

function near(value: number, expected: number, tolerance = 1e-8) {
  assert.ok(Math.abs(value - expected) < tolerance, `${value} differs from ${expected}`);
}

test('neutral background and broadband infra return the actual native buffers for every preset', () => {
  const native = blank();
  native[0] = tone(1);
  for (const state of STATE_IDS) {
    const p = backgroundDefaults(state);
    near(p.exponent!, provisionalValue(`chi_${state}`));
    near(p.knee! ** p.exponent!, provisionalValue(`k_${state}`));
    assert.equal(background(native, state, p), native);
    assert.equal(infra(native, 17, { hz: 0 }, state), native);
  }
  const shifted = background(native, 'wake_ec', { ...backgroundDefaults('wake_ec'), offset: 6 });
  near(shifted[0]![0]!, 10 ** (6 / 20));
  assert.equal(native[0][0], 1);
});

test('aperiodic shape follows the power ratio without phase changes or cross-channel mixing', () => {
  const native = blank();
  const last = native.length - 1;
  native[0] = tone(2, -0.17);
  native[1] = tone(20, 0.42);
  native[last] = tone(2, 1, -3);
  const state = 'wake_eo';
  const base = backgroundDefaults(state);
  const target = { exponent: 2, knee: 4, offset: 3 };
  const edited = background(native, state, target);
  near(norm(edited) / norm(native), 10 ** (target.offset / 20));
  const ratio = (hz: number) => Math.sqrt(
    (provisionalValue('k_wake_eo') + hz ** base.exponent!) /
    (target.knee ** target.exponent + hz ** target.exponent),
  );
  const lowScale = norm([edited[0]!]) / norm([native[0]!]);
  const highScale = norm([edited[1]!]) / norm([native[1]!]);
  near(lowScale / highScale, ratio(2) / ratio(20));
  for (const [ch, row] of edited.entries()) {
    const scale = ch === 1 ? highScale : lowScale;
    for (const [i, x] of row.entries()) near(x, native[ch]![i]! * scale);
  }
});

test('N3 keeps its second knee, finite level at zero knee and exact silence on empty input', () => {
  const native = blank();
  native[0] = tone(1);
  native[1] = tone(35);
  const p = { exponent: 4, knee: 0, offset: 0 };
  const edited = background(native, 'n3', p);
  near(norm(edited), norm(native));
  const relative = norm([edited[1]!]) / norm([edited[0]!]);
  const singleKnee = Math.sqrt((provisionalValue('k_n3') + 35 ** provisionalValue('chi_n3')) / 35 ** 4 /
    (provisionalValue('k_n3') + 1));
  assert.ok(relative > singleKnee);
  assert.equal(norm(background(blank(), 'n3', p)), 0);
});

test('infra tone has the selected rate, stable seed, state-specific topography and native level', () => {
  const native = blank();
  native[0] = tone(1);
  const p = { hz: 0.1 };
  const edited = infra(native, 7, p, 'wake_ec');
  near(norm(edited), norm(native));
  const period = FS / p.hz;
  for (const row of edited) {
    for (let i = period; i < N; i++) near(row[i]!, row[i - period]!);
  }
  assert.deepEqual(infra(native, 7, { ...p, depth: 0.5 }, 'wake_ec'), edited);
  assert.notEqual(infra(native, 8, p, 'wake_ec')[0]![0], edited[0]![0]);
  assert.notEqual(infra(native, 7, p, 'n3')[0]![0], edited[0]![0]);
  near(norm(infra(native, 7, { hz: 0.01 }, 'n3')), norm(native));
  assert.equal(norm(infra(blank(), 7, p, 'n3')), 0);
});
