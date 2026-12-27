import { DURATIONS, preset, type Recipe } from '../mixer/model.ts';
import type { ComparisonReport } from './fixed-export.ts';
import { validateReport } from './fixed-validation.ts';
import { recordingKey } from './recording-key.ts';

/** Only call with measurements issued by the Fixed worker. For an imported
 * report that worker first reproduces its samples and verifies all digests.
 * Matching the entire synthesis key then permits a fresh, neutral mixer
 * rendering. Never substitute a shorter segment or carry over crop filters. */
export function editableFixed(report: ComparisonReport): Recipe | undefined {
  try {
    validateReport(report);
  } catch {
    return undefined;
  }
  const { recipe, effectiveModel } = report.recording;
  const { state, seed, durationS } = recipe;
  const { reference } = report.spec;
  if (effectiveModel !== 'reference' || !DURATIONS.some(s => s === durationS)) return undefined;
  const expected = recordingKey({ state, seed, durationS, reference });
  if (recordingKey({ ...recipe, reference }) !== expected) return undefined;
  return { ...preset(state, seed, reference), timeline: { seconds: durationS, clips: [], markers: [] } };
}
