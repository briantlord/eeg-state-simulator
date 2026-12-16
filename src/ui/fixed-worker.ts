import { replayIdentity, validateReport, sameReport } from './fixed-validation.ts';
import { composeState, type ComposeResult } from '../core/generators/compose.ts';
import { releasedOptions } from '../core/release.ts';
import { enumValue, scalarValue } from '../core/registry.ts';
import { compareFixed, type ComparisonSpec, type FixedComparison } from '../analysis/fixed-comparison.ts';
import {
  recordingIdentity, comparisonReport, comparisonCsv, rawLeadBytes,
  type RecordingIdentity, type FixedRecipe, type ComparisonReport,
} from './fixed-export.ts';

export type FixedCommand =
  | { action: 'generate'; recipe: FixedRecipe }
  | { action: 'replay'; id: number; file: File }
  | { action: 'measure'; id: number; spec: ComparisonSpec }
  | { action: 'download'; id: number; format: 'csv' | 'f64' };

export type FixedReply =
  | { type: 'record'; identity: RecordingIdentity }
  | { type: 'measurement'; id: number; data: FixedComparison; report: ComparisonReport }
  | { type: 'download'; id: number; format: 'csv' | 'f64'; blob: Blob }
  | { type: 'error'; id: number; action: FixedCommand['action']; message: string };

/** One worker per explicit recording. Raw arrays never leave it, except on
 * request for a byte export. A crop or a filter edit can only call measure. */
export function serveFixed(port: Pick<Worker, 'postMessage' | 'onmessage'>): void {
  let record: ComposeResult;
  let identity: RecordingIdentity;
  let last: { id: number; data: FixedComparison } | undefined;
  const send = (message: FixedReply) => port.postMessage(message);
  port.onmessage = async ({ data: request }: MessageEvent<FixedCommand>) => {
    try {
      if (request.action === 'generate' || request.action === 'replay') {
        let expected: ComparisonReport | undefined;
        let recipe: FixedRecipe;
        if (request.action === 'replay') {
          if (request.file.size > 1024 * 1024) throw new Error('Select a JSON report under 1 MiB.'); // @lit-ok import size limit
          try {
            const parsed: ComparisonReport = JSON.parse(await request.file.text());
            validateReport(parsed);
            expected = parsed;
          } catch {
            throw new Error('Choose a valid fixed-recording JSON report from a compatible simulator version.');
          }
          recipe = expected.recording.recipe;
        } else recipe = request.recipe;
        if (record || !enumValue('isf_overview_duration_options').includes(recipe.durationS)) {
          throw new Error('Start a new recording with a supported duration.');
        }
        const fs = scalarValue('fs');
        record = composeState(recipe.seed, recipe.state, recipe.durationS * fs, fs, releasedOptions(recipe.compose));
        identity = await recordingIdentity(record, recipe);
        if (expected && request.action === 'replay') {
          const data = compareFixed(record, expected.spec);
          const original = replayIdentity(identity, expected.recording.appVersion, expected.recording.fingerprint);
          const report = await comparisonReport(original, expected.spec, data);
          if (!sameReport(report, expected)) {
            throw new Error('Exact replay failed. Check the report or use its original browser and simulator version. Your saved samples are unchanged.');
          }
          last = { id: request.id, data };
          send({ type: 'measurement', id: request.id, data, report });
        } else send({ type: 'record', identity });
      } else if (request.action === 'measure') {
        last = undefined;
        const data = compareFixed(record, request.spec);
        const report = await comparisonReport(identity, request.spec, data);
        // Keep the last result for lossless CSV serialization off the UI thread.
        last = { id: request.id, data };
        send({ type: 'measurement', id: request.id, data, report });
      } else {
        if (last?.id !== request.id) throw new Error('The comparison changed. Please export again.');
        const blob = request.format === 'csv'
          ? new Blob([comparisonCsv(last.data)], { type: 'text/csv;charset=utf-8' })
          : new Blob([rawLeadBytes(record)], { type: 'application/octet-stream' });
        send({ type: 'download', id: request.id, format: request.format, blob });
      }
    } catch (error) {
      send({ type: 'error', id: 'id' in request ? request.id : 0, action: request.action,
        message: error instanceof Error ? error.message : String(error) });
    }
  };
}
