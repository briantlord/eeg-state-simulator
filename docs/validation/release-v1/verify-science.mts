/** Falsifiable internal checks and a separate, descriptive ICA stress test.
 * The test matrix is fixed before fitting. No exclusion is selected using truth.
 * Run from the repository root with Node's --experimental-strip-types flag.
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import pkg from '../../../package.json' with { type: 'json' };
import type { ReferenceMode } from '../../../src/analysis/referencing.ts';
import { CHANNELS, CHANNEL_POSITIONS, ALL_CHANNELS } from '../../../src/core/generators/projection.ts';
import { GENERATOR_VERSION, provisionalValue } from '../../../src/core/registry.ts';
import { Rng } from '../../../src/core/rng/xoshiro128pp.ts';
import { STATE_IDS, type StateId } from '../../../src/core/types/state.ts';
import { createLab } from '../../../src/lab/engine.ts';
import { experiment } from '../../../src/lab/model.ts';
import { generateArtifact } from '../../../src/mixer/artifacts/render.ts';
import { baseline } from '../../../src/mixer/baseline.ts';
import { createMixer } from '../../../src/mixer/engine.ts';
import { ARTIFACTS, FS, N, SECONDS, IDS, preset, parseRecipe,
  type ArtifactId, type Signals } from '../../../src/mixer/model.ts';

const seeds = [17041, 38711, 90149];
const references: ReferenceMode[] = ['as-generated', 'linked-mastoid', 'contralateral', 'average', 'laplacian'];
const toleranceUv = 1e-9;
const { values } = parseArgs({ options: { out: { type: 'string' } } });
const out = values.out ?? 'prep/out/phase22/verification/science.json';

function checkError(uv: number, label: string) {
  assert(uv >= 0 && uv <= toleranceUv, `${label} discrepancy ${uv} µV`);
  return uv;
}

function maxError(observed: Signals, expected: (channel: number, t: number) => number) {
  assert.equal(observed.length, CHANNELS.length);
  let worst = 0;
  for (const [c, row] of observed.entries()) {
    assert.equal(row.length, N);
    for (let t = 0; t < N; t++) worst = Math.max(worst, Math.abs(row[t]! - expected(c, t)));
  }
  return worst;
}

function identical(a: Signals, b: Signals, label: string) {
  assert.equal(a.length, CHANNELS.length);
  assert.equal(a.length, b.length);
  for (const [c, row] of a.entries()) {
    assert.equal(row.length, N);
    const bytes = (x: Float64Array) => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
    assert(bytes(row).equals(bytes(b[c]!)), `${label} changed ${CHANNELS[c]}`);
  }
}

function rms(row: Float64Array) {
  return Math.sqrt(row.reduce((sum, v) => sum + v * v, 0) / row.length);
}

function pooled(rows: Signals) {
  return Math.sqrt(rows.reduce((sum, row) => sum + rms(row) ** 2, 0) / rows.length);
}

function lead(signals: Signals, label: string) {
  return signals[CHANNELS.indexOf(label)]!;
}

const run = createLab();
const render = createMixer();

type Scenario = ArtifactId | 'all' | 'none';
function fit(state: StateId, seed: number, reference: ReferenceMode, scenario: Scenario) {
  const recipe = preset(state, seed, reference);
  const selected = ARTIFACTS.filter(id => scenario === 'all' || scenario === id);
  for (const id of selected) recipe.strips[id].mute = false;
  const e = experiment(recipe);
  const off = run(e);
  assert.deepEqual(off.added, selected);
  identical(off.processed, render(recipe, 'recording').mix, 'Disabled processing');
  assert.equal(off.retained, N);
  assert.equal(off.overall.neuralChange, 0);
  assert.equal(off.overall.before, off.overall.after);
  assert.equal(off.overall.distortion, 0);
  e.settings.ica = true;
  const model = run(e);
  identical(model.processed, off.processed, 'Fit without exclusions');
  const components = model.components;
  const rank = CHANNELS.length - Number(reference === 'average' || reference === 'laplacian');
  assert.equal(components.length, rank, 'Unexpected ICA rank');
  assert(components.every(ic => Number.isFinite(ic.kurtosis) && typeof ic.converged === 'boolean'));
  const top = components[0]!;
  assert(components.every(ic => Math.abs(ic.kurtosis) <= Math.abs(top.kurtosis)));
  e.settings.excluded = [0];
  const result = run(e);
  identical(result.contaminated, off.contaminated, 'ICA input');
  assert.equal(result.retained, N);
  const projectionErrorUv = checkError(maxError(result.processed, (c, t) =>
    off.contaminated[c]![t]! - top.map[c]! * top.activation[t]!), 'IC 1 projection');
  const decompositionErrorUv = checkError(maxError(result.processed, (c, t) =>
    off.target[c]![t]! + result.residual[c]![t]! + result.distortion[c]![t]!), 'Recovered signal');
  const error = (x: Signals) => pooled(x.map((row, c) => row.map((v, t) => v - off.target[c]![t]!)));
  const beforeUv = error(off.contaminated), afterUv = error(result.processed);
  const residualUv = pooled(result.residual), targetChangeUv = pooled(result.distortion);
  const neuralChangeUv = pooled(result.neuralChange);
  for (const [key, value] of Object.entries({ before: beforeUv, after: afterUv, residual: residualUv,
    distortion: targetChangeUv, neuralChange: neuralChangeUv })) {
    const score = result.overall[key as keyof typeof result.overall];
    assert(score !== null);
    checkError(Math.abs(score - value), 'Recomputed ' + key);
  }
  const relativeChange = result.overall.relativeChange;
  assert(relativeChange !== null && Number.isFinite(relativeChange) && relativeChange >= 0);
  if (scenario === 'none') {
    assert.equal(beforeUv, 0);
    assert.equal(residualUv, 0);
    assert(components.every(ic => ic.correlation === null));
    checkError(Math.abs(afterUv - targetChangeUv), 'Negative control');
  } else {
    assert(beforeUv > 0);
  }
  return { state, seed, reference, scenario, rank,
    unconverged: components.flatMap((ic, i) => ic.converged ? [] : [i + 1]),
    firstConverged: top.converged, beforeUv, afterUv, residualUv, targetChangeUv,
    neuralChangeUv, neuralChangePercent: 100 * relativeChange,
    errorReductionPercent: beforeUv ? 100 * (1 - afterUv / beforeUv) : null,
    projectionErrorUv, decompositionErrorUv };
}
type Fit = ReturnType<typeof fit>;

function distribution(data: number[]) {
  if (!data.length) return null;
  const sorted = data.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return { min: sorted[0]!, median: (sorted[middle]! + sorted[sorted.length - 1 - middle]!) / 2,
    max: sorted.at(-1)! };
}

function summary(rows: Fit[]) {
  return {
    n: rows.length,
    directions: rows.reduce((n, row) => n + row.rank, 0),
    unconvergedDirections: rows.reduce((n, row) => n + row.unconverged.length, 0),
    fitsWithWarnings: rows.filter(row => row.unconverged.length).length,
    excludedUnconverged: rows.filter(row => !row.firstConverged).length,
    improved: rows.filter(row => row.afterUv < row.beforeUv).length,
    errorReductionPercent: distribution(rows.flatMap(row =>
      row.errorReductionPercent === null ? [] : [row.errorReductionPercent])),
    neuralChangePercent: distribution(rows.map(row => row.neuralChangePercent)),
    beforeUv: distribution(rows.map(row => row.beforeUv)),
    afterUv: distribution(rows.map(row => row.afterUv)),
    residualUv: distribution(rows.map(row => row.residualUv)),
    targetChangeUv: distribution(rows.map(row => row.targetChangeUv)),
  };
}

function icaMatrix() {
  const rows: Fit[] = [];
  for (const seed of seeds) for (const state of STATE_IDS) {
    console.log('ICA and pass-through', seed, state);
    for (const reference of references) {
      const cases: Scenario[] = reference === 'linked-mastoid' ? ['none', ...ARTIFACTS, 'all'] : ['all'];
      for (const scenario of cases) rows.push(fit(state, seed, reference, scenario));
    }
  }
  const groups = (keys: string[], test: (row: Fit, key: string) => boolean) =>
    Object.fromEntries(keys.map(key => [key, summary(rows.filter(row => test(row, key)))]));
  return {
    exclusion: 'IC 1 by absolute excess kurtosis, including warnings. No other processing.',
    target: 'underlying',
    allFits: summary(rows),
    linkedByScenario: groups(['none', ...ARTIFACTS, 'all'], (row, id) =>
      row.reference === 'linked-mastoid' && row.scenario === id),
    allInsertsByReference: groups(references, (row, ref) => row.scenario === 'all' && row.reference === ref),
    rows,
  };
}

/** Reference oracle uses the raw 21-lead inputs, including both mastoids.
 * Resolve left and right from x, and neighbours by squared distance.
 * This does not call applyReference or use its neighbour table. */
function checkReferences(state: StateId, seed: number, base: ReturnType<typeof baseline>) {
  const raw = base.original.map(row => row.slice());
  const recipe = preset(state, seed, 'as-generated');
  for (const id of ARTIFACTS) {
    const strip = recipe.strips[id];
    strip.mute = false;
    const insert = generateArtifact(id, recipe.artifactSeed, strip.params, base);
    for (const [c, row] of raw.entries()) {
      for (let t = 0; t < N; t++) row[t] = row[t]! + insert.signals[c]![t]!;
    }
  }
  const scalp = CHANNELS.map(label => ALL_CHANNELS.indexOf(label));
  const a1 = ALL_CHANNELS.indexOf('A1'), a2 = ALL_CHANNELS.indexOf('A2');
  const nearest = CHANNEL_POSITIONS.map(({ x, y }, c) => {
    const distance = (i: number) => (CHANNEL_POSITIONS[i]!.x - x) ** 2 + (CHANNEL_POSITIONS[i]!.y - y) ** 2;
    return scalp.filter(i => i !== c).sort((i, j) => distance(i) - distance(j)).slice(0, 4);
  });
  return references.map(reference => {
    const observed = render({ ...recipe, reference }, 'recording').mix;
    const refs = CHANNEL_POSITIONS.map(({ x }, c) => {
      if (reference === 'as-generated') return [];
      if (reference === 'average') return scalp;
      if (reference === 'laplacian') return nearest[c]!;
      if (reference === 'contralateral' && x !== 0) return [x < 0 ? a2 : a1];
      return [a1, a2];
    });
    const maxErrorUv = checkError(maxError(observed, (c, t) => {
      const group = refs[c]!;
      let expected = raw[c]![t]!;
      for (const i of group) expected -= raw[i]![t]! / group.length;
      return expected;
    }), reference);
    return { state, seed, reference, maxErrorUv };
  });
}

/** Independent Fourier amplitude. All test frequencies are integer cycles per window. */
function amplitude(x: Float64Array, hz: number) {
  let cosine = 0, sine = 0;
  const step = 2 * Math.PI * hz / FS;
  for (let i = 0; i < x.length; i++) {
    cosine += x[i]! * Math.cos(step * i);
    sine += x[i]! * Math.sin(step * i);
  }
  return 2 * Math.hypot(cosine, sine) / x.length;
}

function alphaCenter(signals: Signals) {
  let sum = 0, weighted = 0;
  for (const label of ['O1', 'O2']) {
    const row = lead(signals, label);
    for (let t = 0; t < N; t += 10 * FS) {
      const x = row.subarray(t, t + 10 * FS);
      for (let tenth = 60; tenth <= 150; tenth++) {
        const hz = tenth / 10;
        const power = amplitude(x, hz) ** 2;
        weighted += hz * power;
        sum += power;
      }
    }
  }
  return weighted / sum;
}

function checkSources(state: StateId, seed: number) {
  const original = preset(state, seed, 'linked-mastoid');
  const faders = [];
  for (const id of IDS) {
    if (id === 'events' && original.strips.events.mute) continue;
    const recipe = structuredClone(original);
    const strip = recipe.strips[id];
    strip.mute = false;
    if (id === 'spindles') strip.params.density = 12;
    const one = render(parseRecipe(recipe), id);
    if (id === 'spindles') assert.equal(one.starts.length, 12 * SECONDS / 60);
    strip.gain = 2;
    const two = render(parseRecipe(recipe), id);
    const maxErrorUv = checkError(maxError(two.mix, (c, t) =>
      one.mix[c]![t]! + one.source[c]![t]!), 'Fader ' + id);
    const unitRmsUv = pooled(one.source);
    if (id !== 'events') assert(unitRmsUv > 0, 'Silent ' + id);
    faders.push({ id, unitRmsUv, maxErrorUv });
  }
  const retune = (hz: number) => {
    const recipe = structuredClone(original);
    recipe.strips.alpha.mute = false;
    recipe.strips.alpha.params.hz = hz;
    const center = alphaCenter(render(parseRecipe(recipe), 'alpha').source);
    assert(Math.abs(center - hz) < 1, `Requested ${hz} Hz but alpha centroid was ${center} Hz`);
    return center;
  };
  const centerAt8Hz = retune(8), centerAt12Hz = retune(12);
  assert(centerAt12Hz - centerAt8Hz > 2.5);
  return { state, seed, faders, centerAt8Hz, centerAt12Hz };
}

const absolutePeak = (x: Float64Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

function checkInserts(state: StateId, seed: number, base: ReturnType<typeof baseline>) {
  const level = 30;
  const widths = { blink: Math.round(0.3 * FS), saccade: Math.round(0.5 * FS) + 2 * Math.round(0.04 * FS),
    emg: Math.round(0.65 * FS), pop: Math.round(1.5 * FS), contact: Math.round(0.9 * FS) };
  return ARTIFACTS.map(id => {
    const recipe = preset(state, seed, 'as-generated');
    const strip = recipe.strips[id], p = strip.params;
    strip.mute = false;
    p.uv = level;
    if (id === 'saccade') p.direction = 1;
    if (id === 'emg') p.side = -100;
    if (id === 'ecg') { p.axis = 90; p.delay = 125; }
    if (id === 'mains') { p.hz = 50; p.harmonic = 25; }
    if ('lead' in p) p.lead = CHANNELS.indexOf('F3');
    const { source, mix, annotations } = render(parseRecipe(recipe), id);
    assert.equal(annotations.length, 1);
    assert.equal(annotations[0]!.id, id);
    const spans = annotations[0]!.spans;
    const addErrorUv = checkError(maxError(mix, (c, t) =>
      base.original[c]![t]! + source[c]![t]!), 'Injection ' + id);
    let levelErrorUv = 0;
    const near = (x: number, target = level) => {
      levelErrorUv = Math.max(levelErrorUv, checkError(Math.abs(x - target), 'Level or field ' + id));
    };
    if ('lead' in p) {
      for (const [c, row] of source.entries()) if (CHANNELS[c] !== 'F3') near(absolutePeak(row), 0);
    }
    if (id === 'ecg') {
      const delay = Math.round(FS * 0.125);
      const expected = base.rPeaks.map(t => Math.round(FS * t) + delay)
        .filter(t => t >= 0 && t < N).map(start => ({ start, end: start + 1 }));
      assert(expected.length > 0);
      assert.deepEqual(spans, expected);
      const scale = level / absolutePeak(base.ecg) / Math.max(...CHANNEL_POSITIONS.map(p => p.y));
      near(maxError(source, (c, t) => t < delay ? 0 :
        CHANNEL_POSITIONS[c]!.y * scale * base.ecg[t - delay]!), 0);
    } else if (id === 'mains') {
      assert.equal(spans.length, 0);
      for (const [c, row] of source.entries()) {
        // Reuse the specified random stream but measure gain from Fourier coefficients.
        const rng = Rng.substream(seed, 'line_noise/' + CHANNELS[c]);
        rng.nextFloat(); // phase
        const gain = Math.max(0, level * (1 + provisionalValue('line_noise_gain_cv') * rng.normal()));
        near(amplitude(row, 50), gain);
        near(amplitude(row, 100), gain / 4);
        near(rms(row), Math.hypot(gain, gain / 4) / Math.SQRT2);
      }
    } else if (id === 'drift') {
      assert.equal(spans.length, 0);
      const row = lead(source, 'F3');
      near(rms(row));
      near(row.reduce((a, b) => a + b, 0) / N, 0);
    } else {
      const count = p.rate! * SECONDS / 60;
      assert.equal(spans.length, count);
      const mask = new Uint8Array(N);
      for (const [j, { start, end }] of spans.entries()) {
        assert(start >= Math.floor(j * N / count) && end <= Math.floor((j + 1) * N / count));
        assert.equal(end - start, widths[id]);
        mask.fill(1, start, end);
        const segment = (label: string) => lead(source, label).subarray(start, end);
        if (id === 'blink') {
          near(Math.max(...segment('Fp1')));
          near(Math.max(...segment('Fp2')));
          assert(absolutePeak(segment('O1')) < absolutePeak(segment('Fp1')));
        } else if (id === 'saccade') {
          near(-Math.min(...segment('F7')));
          near(Math.max(...segment('F8')));
          near(absolutePeak(segment('Fz')), 0);
        } else if (id === 'emg') {
          near(rms(segment('T3')));
          near(rms(segment('T4')), 0);
        } else if (id === 'pop') {
          near(Math.abs(segment('F3')[0]!));
          near(Math.abs(segment('F3')[FS / 2]!), level / Math.E);
        } else {
          near(rms(segment('F3')));
        }
      }
      for (const row of source) {
        for (let t = 0; t < N; t++) if (!mask[t]) assert.equal(Math.abs(row[t]!), 0);
      }
    }
    p.uv = 2 * level;
    const twice = render(parseRecipe(recipe), id);
    assert.deepEqual(twice.annotations[0]!.spans, spans);
    const gainErrorUv = checkError(maxError(twice.source, (c, t) => 2 * source[c]![t]!), 'Gain ' + id);
    // A non-integer-second window exercises sample accuracy even for continuous inserts.
    const start = 3 * FS + 17, end = start + FS;
    p.uv = level;
    recipe.timeline = { seconds: SECONDS, clips: [{ track: id, start, end, from: 1, to: 1, fade: 0 }], markers: [] };
    const clip = render(parseRecipe(recipe), id);
    assert.deepEqual(clip.annotations[0]!.coverage, [{ start, end }]);
    assert.deepEqual(clip.annotations[0]!.spans, id === 'ecg'
      ? spans.filter(event => event.start >= start && event.start < end) : [{ start, end }]);
    assert(pooled(clip.source) > 0);
    for (const row of clip.source) {
      assert.equal(absolutePeak(row.subarray(0, start)), 0);
      assert.equal(absolutePeak(row.subarray(end)), 0);
    }
    return { state, seed, id, events: spans.length, addErrorUv, levelErrorUv, gainErrorUv };
  });
}

function controlMatrix() {
  const sources = [], inserts = [], referencing = [];
  for (const seed of seeds) for (const state of STATE_IDS) {
    console.log('Source, artifact and reference checks', seed, state);
    const base = baseline(state, seed);
    sources.push(checkSources(state, seed));
    inserts.push(...checkInserts(state, seed, base));
    referencing.push(...checkReferences(state, seed, base));
  }
  const faders = sources.flatMap(row => row.faders);
  return {
    faders: faders.length, nonSilent: faders.filter(f => f.unitRmsUv > 0).length,
    maxFaderErrorUv: Math.max(...faders.map(row => row.maxErrorUv)),
    centerAt8Hz: distribution(sources.map(row => row.centerAt8Hz)),
    centerAt12Hz: distribution(sources.map(row => row.centerAt12Hz)),
    maxLevelErrorUv: Math.max(...inserts.map(row => row.levelErrorUv)),
    maxInsertGainErrorUv: Math.max(...inserts.map(row => row.gainErrorUv)),
    maxAddErrorUv: Math.max(...inserts.map(row => row.addErrorUv)),
    maxReferenceErrorUv: Math.max(...referencing.map(row => row.maxErrorUv)),
    sources, inserts, referencing,
  };
}

const controls = controlMatrix();
const ica = icaMatrix();
const report = {
  schema: 'eeg-simulator-science-v1', app: pkg.version, generator: GENERATOR_VERSION,
  node: process.version, seeds, states: STATE_IDS, references, fsHz: FS, samples: N,
  toleranceUv, controls, ica,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
console.log('Scientific checks passed.', controls.faders, 'faders,', controls.inserts.length, 'inserts,',
  controls.referencing.length, 'references,', ica.rows.length, 'ICA fits. See', out);
console.log('Unconverged ICA directions', ica.allFits.unconvergedDirections, 'of', ica.allFits.directions);
