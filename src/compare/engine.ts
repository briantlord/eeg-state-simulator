import { CHANNELS } from '../core/generators/projection.ts';
import { assertSeed } from '../core/validation.ts';
import { createLab, score, type LabContext } from '../lab/engine.ts';
import { experiment, parseExperiment, type Result, type Settings } from '../lab/model.ts';
import { audible, FS, IDS, type Recipe, type Signals } from '../mixer/model.ts';
import type { Span } from '../mixer/artifacts/types.ts';
import { eventRecovery, sharedTimes, sourceDistortion, spectrum } from './metrics.ts';
import { bands, MAX_TRIALS, MAX_VALUES, type Metrics, type Plan, type Progress, type Request, type Response,
  type Row } from './types.ts';

export type * from './types.ts';
export { bands, MAX_TRIALS, MAX_VALUES };
const parameters = ['threshold', 'highpass', 'lowpass', 'notch'];

function validate(plan: Plan) {
  if (!Number.isSafeInteger(plan.trials) || plan.trials < 1 || plan.trials > MAX_TRIALS ||
      !Number.isSafeInteger(plan.lead) || !CHANNELS[plan.lead] || !IDS.includes(plan.source)) {
    throw new Error('Choose a valid lead, source and trial count.');
  }
  const { sweep } = plan;
  if (plan.band !== undefined && !Object.hasOwn(bands, plan.band)) throw new Error('Choose a valid frequency band.');
  if (sweep !== undefined && (!sweep || !parameters.includes(sweep.parameter) ||
      !Array.isArray(sweep.values) || !sweep.values.length || sweep.values.length > MAX_VALUES ||
      new Set(sweep.values).size !== sweep.values.length)) {
    throw new Error('Select a valid sweep with distinct values.');
  }
  const base = experiment(plan.recipe);
  const { recipe, settings: a } = parseExperiment({ ...base, settings: plan.a });
  const { settings: b } = parseExperiment({ ...base, settings: plan.b });
  if (a.target !== b.target) throw new Error('Both pipelines must use the same target.');
  assertSeed(recipe.seed + plan.trials - 1);
  assertSeed(recipe.artifactSeed + plan.trials - 1);

  // Never infer that IC numbers indicate the same source in a different
  // recording. A changing fit requires explicit consent to a rank heuristic.
  const parameter = sweep?.parameter;
  const newFit = sweep && parameter && parameter !== 'threshold' &&
    sweep.values.some(x => x !== b.filters[parameter]);
  if (plan.rankRule !== true && ((plan.trials > 1 && (a.excluded.length || b.excluded.length)) ||
      (newFit && b.excluded.length))) {
    throw new Error('Changing ICA fits requires the explicit kurtosis-rank rule or clearing exclusions.');
  }
  // Validate the entire grid before emitting the first observation.
  const variants = sweep ? sweep.values.map(value => {
    const settings = structuredClone(b);
    if (sweep.parameter === 'threshold') settings.threshold = value;
    else settings.filters[sweep.parameter] = value;
    return { value, settings: parseExperiment({ ...base, settings }).settings };
  }) : [{ value: null, settings: b }];
  return { recipe, a, variants };
}

interface Reference {
  neural: Signals;
  source: Signals | undefined;
  events: Span[];
}

function reference(context: LabContext, recipe: Recipe, id: Plan['source']): Reference {
  const { render, raw } = context;
  const track = render(recipe, id);
  const source = audible(recipe, id) ? track.source : undefined;
  const events: Span[] = [];
  const n = raw.mix[0]!.length;
  const radius = FS / 4; // @lit-ok quarter-second half-window around a point annotation
  function around(sample: number) {
    events.push({ start: Math.max(0, sample - radius), end: Math.min(n, sample + radius) });
  }
  for (const annotation of track.annotations) {
    for (const span of annotation.spans) {
      if (annotation.id === 'ecg') around(span.start);
      else events.push(span);
    }
  }
  if (audible(recipe, 'spindles')) {
    const { starts } = id === 'spindles' ? track : render(recipe, 'spindles');
    for (const seconds of starts) {
      const start = Math.round(seconds * FS);
      if (start >= 0 && start < n) events.push({ start, end: Math.min(n, start + FS) });
    }
  }
  for (const marker of recipe.timeline?.markers ?? []) around(marker.sample);
  return { neural: raw.neural, source, events };
}

interface Arm {
  data: Result;
  isolated: Signals | undefined;
}

function paired(a: Arm, b: Arm, truth: Reference, lead: number, band: Plan['band']):
    Omit<Row, 'seed' | 'artifactSeed' | 'value'> {
  const { common, rejected, windows, usable } = sharedTimes(a.data.rejected, b.data.rejected, truth.events);
  const target = a.data.target[lead]!;
  function metrics({ data, isolated }: Arm): Metrics {
    const result = data.processed[lead]!;
    // If no additional gaps were introduced, the lab already computed the
    // exact required score. Otherwise recompute on the shared subset.
    const pooled = common === data.retained ? data.overall : score({ ...data, rejected }, truth.neural).overall;
    return {
      score: pooled, retained: data.retained, lostEnergy: data.overall.lostEnergy,
      ...sourceDistortion(truth.source, isolated, rejected),
      spectrum: spectrum(result, windows, band),
      ...eventRecovery(target, result, usable),
      components: data.components.length,
      unconverged: data.components.flatMap((c, i) => c.converged ? [] : [i + 1]),
    };
  }
  return {
    samples: rejected.length, common, events: truth.events.length,
    usableEvents: usable.length, windows: windows.length, target: spectrum(target, windows, band),
    a: metrics(a), b: metrics(b),
  };
}

/** Each sweep value uses the identical frozen recipe within a trial. Generate
 * only one pair at a time and keep the current lab fit for threshold sweeps.
 * Seed increments are checked up front, so there is no silent uint32 wrap. */
export function* compare(plan: Plan): Generator<Progress> {
  const { recipe: original, a, variants } = validate(plan);
  const run = createLab();
  const { trials, lead, source, band } = plan;
  const total = trials * variants.length;
  let done = 0;
  for (let trial = 0; trial < trials; trial++) {
    const recipe = { ...original, seed: original.seed + trial, artifactSeed: original.artifactSeed + trial };
    let truth: Reference | undefined;
    function evaluate(settings: Settings): Arm {
      let isolated: Signals | undefined;
      const data = run({ ...experiment(recipe), settings }, context => {
        truth ??= reference(context, recipe, source);
        if (truth.source) isolated = context.apply(truth.source);
      });
      return { data, isolated };
    }
    const first = evaluate(a);
    const signature = JSON.stringify(a);
    for (const { settings, value } of variants) {
      const second = JSON.stringify(settings) === signature ? first : evaluate(settings);
      const row: Row = {
        seed: recipe.seed, artifactSeed: recipe.artifactSeed, value,
        ...paired(first, second, truth!, lead, band),
      };
      done++;
      if (done === 1) {
        // Never transfer arrays backing the frozen lab cache or subsequent rows.
        const trace = {
          target: first.data.target[lead]!.slice(),
          a: first.data.processed[lead]!.slice(), b: second.data.processed[lead]!.slice(),
          rejectedA: first.data.rejected.slice(), rejectedB: second.data.rejected.slice(),
        };
        yield { row, done, total, trace };
      } else yield { row, done, total };
    }
  }
}

export function serveCompare(port: Pick<Worker, 'onmessage' | 'postMessage'>) {
  port.onmessage = ({ data: { revision, plan } }: MessageEvent<Request>) => {
    try {
      for (const progress of compare(plan)) {
        port.postMessage({ revision, ...progress } satisfies Response);
      }
    } catch (error) {
      port.postMessage({ revision, error: error instanceof Error ? error.message : 'Comparison failed.' } satisfies Response);
    }
  };
}
