/** One unreferenced recording belongs to the worker. Only plot data crosses to the UI. */
import { uiDomain } from '../core/registry.ts';
import { prepareSpectrum, type PreparedSpectrum } from '../render/spectrum.ts';
import {
  fullBandComparison, prepareFullBandRecording, referenceFullBandRecording,
  type FullBandOptions, type PreparedFullBandRecording,
} from './fullband.ts';
import { recordingKey } from './recording-key.ts';

export interface FullBandRequest {
  id: number;
  options: FullBandOptions;
}

export interface FullBandView {
  overviewRaw: Float64Array;
  overviewHighPassed: Float64Array;
  overviewFs: number;
  startS: number;
  endS: number;
  spectrum: PreparedSpectrum;
}

export type FullBandReply =
  | { id: number; type: 'measuring'; synthesized: boolean; retainedBytes: number }
  | { id: number; type: 'ready'; view: FullBandView }
  | { id: number; type: 'error'; message: string };

// A subarray would transfer the entire FFT backing store. Copy just the displayed bins.
function visibleBins(psd: PreparedSpectrum['rawPsd'], lo: number, hi: number) {
  let start = 0;
  while (start < psd.freqs.length && psd.freqs[start]! < lo) start++;
  let end = start;
  while (end < psd.freqs.length && psd.freqs[end]! <= hi) end++;
  return { freqs: psd.freqs.slice(start, end), power: psd.power.slice(start, end) };
}

function measure(record: PreparedFullBandRecording, options: FullBandOptions): FullBandView {
  const referenced = referenceFullBandRecording(record, options.reference);
  const index = referenced.labels.indexOf('Fz');
  const comparison = fullBandComparison(referenced, 'Fz');
  if (!comparison) throw new Error('Select a longer record for the filters to settle.');
  const { lo, hi } = uiDomain('isf_spectrum_range');
  const spectrum = prepareSpectrum({
    raw: comparison.raw, filtered: comparison.filtered, fs: referenced.fs,
    spec: referenced.comparisonSpec, fMin: lo, fMax: hi,
    showFiltered: true, estimator: 'full-record',
  });
  const firstHz = Math.max(lo, spectrum.resolvedFromHz);
  return {
    overviewRaw: referenced.overviewRaw[index]!,
    overviewHighPassed: referenced.overviewHighPassed[index]!,
    overviewFs: referenced.overviewFs,
    startS: comparison.startS, endS: comparison.endS,
    spectrum: {
      ...spectrum,
      rawPsd: visibleBins(spectrum.rawPsd, firstHz, hi),
      filtPsd: visibleBins(spectrum.filtPsd!, firstHz, hi),
    },
  };
}

/** The transferable arrays are derived measurements, never cached lead buffers. */
export function viewBuffers(view: FullBandView): Transferable[] {
  const { rawPsd, filtPsd } = view.spectrum;
  return [view.overviewRaw, view.overviewHighPassed, rawPsd.freqs, rawPsd.power,
    filtPsd!.freqs, filtPsd!.power].map(array => array.buffer as ArrayBuffer);
}

export function createFullBandComputer(send: (reply: FullBandReply, transfer: Transferable[]) => void) {
  let cached: { key: string; record: PreparedFullBandRecording } | null = null;
  return ({ id, options }: FullBandRequest): void => {
    try {
      const key = recordingKey(options);
      const synthesized = cached?.key !== key;
      if (!cached || synthesized) {
        // Release the prior long record before allocating the next one.
        cached = null;
        cached = { key, record: prepareFullBandRecording(options) };
      }
      send({ id, type: 'measuring', synthesized, retainedBytes: cached.record.retainedBytes }, []);
      const view = measure(cached.record, options);
      send({ id, type: 'ready', view }, viewBuffers(view));
    } catch (error) {
      send({ id, type: 'error', message: error instanceof Error ? error.message : String(error) }, []);
    }
  };
}
