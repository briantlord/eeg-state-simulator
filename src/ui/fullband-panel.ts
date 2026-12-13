/** Lazy continuous-record view. All synthesis, filtering and FFTs run in the worker. */
import { sleepModelLabel, type FullBandOptions } from './fullband.ts';
import type { FullBandReply, FullBandRequest, FullBandView } from './fullband-compute.ts';
import { recordingKey } from './recording-key.ts';
import { drawTrace } from '../render/trace.ts';
import { drawPreparedSpectrum } from '../render/spectrum.ts';
import { scalarValue } from '../core/registry.ts';

export function mountFullBandPanel(
  readOptions: () => FullBandOptions,
  isCausal: () => boolean,
): { invalidate(): void } {
  const host = document.getElementById('fullband') as HTMLDetailsElement;
  const status = document.getElementById('fullband-status')!;
  const trace = document.getElementById('fullband-trace') as HTMLCanvasElement;
  const spectrum = document.getElementById('fullband-spectrum') as HTMLCanvasElement;
  let worker: Worker | null = null;
  let pending: (FullBandRequest & { key: string }) | null = null;
  let ready: { key: string; reference: FullBandOptions['reference']; view: FullBandView } | null = null;
  let serial = 0;
  let synthesisCount = 0;
  host.dataset['synthesisCount'] = '0';

  function hide(message: string, busy = false): void {
    trace.hidden = spectrum.hidden = true;
    delete host.dataset['recordKey'];
    host.dataset['busy'] = String(busy);
    status.textContent = message;
  }

  function stopWorker(): void {
    worker?.terminate();
    worker = null;
    pending = ready = null;
    delete host.dataset['retainedBytes'];
  }

  function fail(error: unknown): void {
    stopWorker();
    const message = error instanceof Error ? error.message : String(error);
    hide(`Full-band view unavailable: ${message}. Close and reopen to retry.`);
  }

  function render(options: FullBandOptions, view: FullBandView): void {
    trace.hidden = spectrum.hidden = false;
    drawTrace(trace, {
      channels: [view.overviewRaw, view.overviewHighPassed], labels: ['Fz full', 'Fz HP'],
      fs: view.overviewFs, windowS: options.durationS, tOffsetS: 0,
      measurement: view,
      sensitivityUvPerMm: scalarValue('display_sensitivity'),
      pxPerMm: scalarValue('display_px_per_mm'),
    });
    drawPreparedSpectrum(spectrum, view.spectrum);
    const model = sleepModelLabel(options.compose?.spectralModel, options.state, options.compose?.participantSeed);
    status.textContent = `${options.state} · seed ${options.seed} · ${options.reference} · ${model} · ` +
      `${options.durationS} s continuous record · Fz · comparison HP ${view.spectrum.spec.highpassHz} Hz. ` +
      `Both spectra use ${view.startS.toFixed(1)}-${view.endS.toFixed(1)} s, ` +
      `excluding shaded edges. Resolution ${view.spectrum.resolvedFromHz.toFixed(4)} Hz. ` + // @lit-ok display precision
      'Both traces share the same anti-alias filter and voltage scale. Cortical ISF remains provisional.';
    // Keep the requested model and participant in the visible provenance even if
    // a different selection happens to share precisely this recording.
    host.dataset['recordKey'] = JSON.stringify(options);
    host.dataset['busy'] = 'false';
  }

  function startWorker(): Worker {
    const instance = new Worker(new URL('./signal-worker.ts', import.meta.url), { type: 'module', name: 'continuous' });
    instance.onerror = event => {
      event.preventDefault();
      if (worker === instance) fail(event.message || 'Unable to load the continuous record worker');
    };
    instance.onmessageerror = () => {
      if (worker === instance) fail('Unable to read the continuous record');
    };
    instance.onmessage = ({ data }: MessageEvent<FullBandReply>) => {
      if (worker !== instance || !pending || pending.id !== data.id) return;
      if (!host.open || isCausal()) return invalidate();
      if (data.type === 'error') return fail(data.message);
      if (data.type === 'measuring') {
        if (data.synthesized) host.dataset['synthesisCount'] = String(++synthesisCount);
        host.dataset['retainedBytes'] = String(data.retainedBytes);
        status.textContent = 'Measuring the Fz spectrum.';
        return;
      }
      ready = { key: pending.key, reference: pending.options.reference, view: data.view };
      pending = null;
      // Check the latest controls again before painting. A reference edit
      // during synthesis needs only a new measurement of the retained record.
      invalidate();
    };
    return instance;
  }

  function invalidate(resize = false): void {
    // Comparison and anti-alias filtering use zero phase, including future context.
    if (!host.open || isCausal()) {
      if (pending) stopWorker();
      hide(host.open
        ? 'Continuous comparison is unavailable in causal mode. Select zero-phase to view it.'
        : 'Open to generate the continuous view.');
      return;
    }
    try {
      const options = readOptions();
      const key = recordingKey(options);
      if (ready && ready.key === key && ready.reference === options.reference) {
        if (resize || host.dataset['recordKey'] !== JSON.stringify(options)) render(options, ready.view);
        return;
      }
      // At most one worker request is in flight. Coalesce reference edits
      // behind it; cancel CPU work immediately if the underlying signal changes.
      if (pending?.key === key) return;
      if (pending) stopWorker();
      ready = null;
      hide('Preparing continuous record.', true);
      worker ??= startWorker();
      const request: FullBandRequest = { id: ++serial, options };
      pending = { ...request, key };
      worker.postMessage(request);
    } catch (error) {
      fail(error);
    }
  }

  hide('Open to generate the continuous view.');
  host.addEventListener('toggle', () => invalidate());
  window.addEventListener('resize', () => { if (ready && host.open) invalidate(true); });
  if (host.open) invalidate();
  return { invalidate };
}
