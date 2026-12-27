import { createMixer } from '../mixer/engine.ts';
import { audible, IDS, type Recipe, type Signals } from '../mixer/model.ts';
import { filterSignals, rejectionMask, type Filters } from './filters.ts';
import { fitIca, projectIca, type IcaComponent, type IcaFit } from './ica.ts';
import { parseExperiment, type Experiment, type Result, type Score } from './model.ts';

function difference(a: Signals, b: Signals) {
  return a.map((row, c) => {
    const other = b[c]!;
    const out = new Float64Array(row.length);
    for (let i = 0; i < row.length; i++) out[i] = row[i]! - other[i]!;
    return out;
  });
}

/** Preserve the actual solo/mute decisions. Simply flipping bypass would
 * un-solo an isolated blink and insert EEG that was never in the input. */
export function matchedInput(render: ReturnType<typeof createMixer>, recipe: Recipe) {
  const { mix, added } = render(recipe, 'recording');
  const recording = audible(recipe, 'recording');
  const active = structuredClone(recipe);
  active.bypass = true;
  for (const id of IDS) {
    active.strips[id].mute = !audible(recipe, id);
    active.strips[id].solo = false;
  }
  const underlying = added.length ? render(active, 'recording').mix : mix;
  active.strips.recording.mute = true;
  const neural = recording ? render(active, 'recording').mix : underlying;
  return { mix, underlying, neural, added, recording };
}

type Input = ReturnType<typeof matchedInput>;

/** In-worker access for benchmarking. The fit always belongs to the filtered
 * observation, never to the isolated source being measured. */
export interface LabContext {
  fit: IcaFit | undefined;
  raw: Input;
  render: ReturnType<typeof createMixer>;
  apply: (track: Signals) => Signals;
}

function filtered(input: Input, settings: Filters) {
  const mix = filterSignals(input.mix, settings);
  const underlying = input.underlying === input.mix ? mix : filterSignals(input.underlying, settings);
  const neural = input.neural === input.underlying ? underlying : filterSignals(input.neural, settings);
  return { mix, underlying, neural };
}

/** Diagnostic only, computed after fitting. No truth data is passed to ICA. */
function artifactCorrelation(ic: IcaComponent, noise: Signals) {
  const x = new Float64Array(ic.activation.length);
  for (const [c, row] of noise.entries()) {
    const w = ic.weights[c]!;
    for (let i = 0; i < x.length; i++) x[i] = x[i]! + w * row[i]!;
  }
  const mean = x.reduce((s, v) => s + v, 0) / x.length;
  let xx = 0, xy = 0, yy = 0;
  for (let i = 0; i < x.length; i++) {
    const a = x[i]! - mean;
    const b = ic.activation[i]!;
    xx += a * a;
    yy += b * b;
    xy += a * b;
  }
  return xx <= Number.EPSILON || yy <= Number.EPSILON ? null : Math.min(1, Math.abs(xy) / Math.sqrt(xx * yy));
}

interface Scored {
  contaminated: Signals;
  target: Signals;
  residual: Signals;
  distortion: Signals;
  neuralChange: Signals;
  error: Signals;
  rejected: Uint8Array;
}

/** Pool sums of squares across all retained lead-samples for the overall
 * score. Rejection uses one time mask for all channels and both comparisons. */
export function score(data: Scored, neural: Signals) {
  const samples = data.rejected.length;
  if (!neural.length || [neural, data.contaminated, data.target, data.residual, data.distortion,
    data.neuralChange, data.error].some(rows => rows.length !== neural.length || rows.some(row => row.length !== samples))) {
    throw new Error('Recovery scoring requires a common recording length, channel count and time mask.');
  }
  const retained = samples - data.rejected.reduce((a, b) => a + b, 0);
  type Energy = { before: number; after: number; residual: number; distortion: number;
    change: number; neural: number; rejected: number };
  const zero = (): Energy => ({
    before: 0, after: 0, residual: 0, distortion: 0, change: 0, neural: 0, rejected: 0,
  });
  const total = zero();
  function summarize(e: Energy, leads: number): Score {
    const rms = (v: number) => retained ? Math.sqrt(v / (retained * leads)) : null;
    return {
      before: rms(e.before), after: rms(e.after),
      residual: rms(e.residual), distortion: rms(e.distortion), neuralChange: rms(e.change),
      relativeChange: e.neural ? Math.sqrt(e.change / e.neural) : null,
      lostEnergy: e.neural + e.rejected ? e.rejected / (e.neural + e.rejected) : null,
    };
  }
  const scores = neural.map((row, c) => {
    const e = zero();
    for (let i = 0; i < samples; i++) {
      if (data.rejected[i]) {
        e.rejected += row[i]! ** 2;
        continue;
      }
      e.neural += row[i]! ** 2;
      e.before += (data.contaminated[c]![i]! - data.target[c]![i]!) ** 2;
      e.after += data.error[c]![i]! ** 2;
      e.residual += data.residual[c]![i]! ** 2;
      e.distortion += data.distortion[c]![i]! ** 2;
      e.change += data.neuralChange[c]![i]! ** 2;
    }
    for (const key of Object.keys(e) as (keyof Energy)[]) total[key] += e[key];
    return summarize(e, 1);
  });
  return { retained, scores, overall: summarize(total, neural.length) };
}

export function createLab(sharedRender?: ReturnType<typeof createMixer>) {
  const render = sharedRender ?? createMixer();
  let sourceKey: string | undefined, filterKey: string | undefined;
  let raw: Input;
  let signals: ReturnType<typeof filtered>;
  let fit: IcaFit | undefined;

  return function run(request: Experiment, inspect?: (context: LabContext) => void): Result {
    const { recipe, settings } = parseExperiment(request);
    const source = JSON.stringify(recipe);
    const frequency = JSON.stringify(settings.filters);
    if (source !== sourceKey) {
      raw = matchedInput(render, recipe);
      sourceKey = source;
      filterKey = undefined;
    }
    if (frequency !== filterKey) {
      signals = filtered(raw, settings.filters);
      filterKey = frequency;
      fit = undefined;
    }
    // Only observed, filtered EEG enters the fit. Changing the scoring target,
    // excluded components or rejection rule never changes its decomposition.
    const activeFit = settings.ica ? (fit ??= fitIca(signals.mix)) : undefined;
    const transform = (input: Signals) => settings.excluded.length
      ? projectIca(activeFit!, input, settings.excluded) : input;
    inspect?.({ fit: activeFit, raw, render, apply: track => transform(filterSignals(track, settings.filters)) });
    const processed = transform(signals.mix);
    const target = raw[settings.target];
    const clean = signals[settings.target];
    const targetOut = clean === signals.mix ? processed : transform(clean);
    const neuralOut = clean === signals.neural ? targetOut : transform(signals.neural);
    const result = {
      target, contaminated: raw.mix, processed,
      error: difference(processed, target),
      residual: difference(processed, targetOut),
      distortion: difference(targetOut, target),
      neuralChange: difference(neuralOut, raw.neural),
      rejected: rejectionMask(processed, settings.threshold, settings.padMs),
    };
    const noise = settings.ica ? difference(signals.mix, clean) : undefined;
    return {
      ...result, ...score(result, raw.neural), added: raw.added, recording: raw.recording,
      components: activeFit ? activeFit.components.map(ic => ({
        map: ic.map, activation: ic.activation, kurtosis: ic.kurtosis, converged: ic.converged,
        correlation: artifactCorrelation(ic, noise!),
      })) : [],
    };
  };
}

export interface Request { revision: number; experiment: Experiment }
export type Response = { revision: number } & ({ result: Result } | { error: string });
export function serveLab(port: Pick<Worker, 'onmessage' | 'postMessage'>) {
  const run = createLab();
  port.onmessage = ({ data: { revision, experiment } }: MessageEvent<Request>) => {
    try {
      // Clone rather than transfer arrays shared with the worker's frozen fit.
      port.postMessage({ revision, result: run(experiment) } satisfies Response);
    } catch (err) {
      port.postMessage({ revision, error: err instanceof Error ? err.message : 'Processing failed.' } satisfies Response);
    }
  };
}
