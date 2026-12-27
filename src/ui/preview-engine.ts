/** Worker-owned segmented preview. Continuous analyses use the separate full-band path. */
import type { FilterSpec } from '../core/filters/hpf.ts';
import type { ComposeResult } from '../core/generators/compose.ts';
import { scalarValue } from '../core/registry.ts';
import type { StateId } from '../core/types/state.ts';
import type { FullBandOptions } from './fullband.ts';
import { recordingKey } from './recording-key.ts';
import { SignalStream, type FilteredSegments } from './stream.ts';

export interface PreviewRequest {
  readonly seed: number;
  readonly state: StateId;
  readonly compose: NonNullable<FullBandOptions['compose']>;
  readonly segmentIndex: number;
  /** Absolute segment at which the uninterrupted forward filter started. */
  readonly filterOrigin: number;
  readonly spec: FilterSpec;
}

export interface PreviewStats {
  readonly streams: number;
  readonly retainedBytes: number;
  /** Cumulative calls to composeState, including speculative prefetch and evicted streams. */
  readonly generations: number;
}

/** Structured-clone this frame. Transferring its buffers would detach the worker's history. */
export interface PreviewFrame {
  readonly current: ComposeResult;
  readonly previous: ComposeResult | null;
  readonly filtered: FilteredSegments;
  readonly stats: PreviewStats;
}

const maxStreams = 4; // @lit-ok operational cache size
const maxBytes = 96 * 1024 * 1024; // @lit-ok worker cache limit in bytes

function keyFor(req: PreviewRequest): string {
  return recordingKey({
    seed: req.seed, state: req.state, compose: req.compose,
    durationS: scalarValue('display_buffer_s'), reference: 'as-generated',
  });
}

/** A filter's current view may alias its forward pass. Charge each backing store once. */
function storageBytes(stream: SignalStream): number {
  const seen = new Set<object>();
  let bytes = 0;
  function visit(value: unknown): void {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) visit(value.buffer);
    else if (value instanceof ArrayBuffer) bytes += value.byteLength;
    else for (const child of Object.values(value)) visit(child);
  }
  visit(stream);
  return bytes;
}

// N1, N2 and REM share the fitted samples but still report the *selected* model.
// Never mutate the cached truth, including the previous segment at a join.
export function labeled(segment: ComposeResult, req: PreviewRequest): ComposeResult {
  const model = req.compose.spectralModel;
  if (!model || req.state === 'wake_ec' || req.state === 'wake_eo' ||
      segment.truth.spectralModel === model) return segment;
  return { ...segment, truth: { ...segment.truth, spectralModel: model } };
}

interface Entry {
  stream: SignalStream;
  bytes: number;
}

export class PreviewEngine {
  private readonly cache = new Map<string, Entry>();
  private bytes = 0;
  private generations = 0;

  get stats(): PreviewStats {
    return { streams: this.cache.size, retainedBytes: this.bytes, generations: this.generations };
  }

  private take(key: string): SignalStream | undefined {
    const entry = this.cache.get(key);
    if (entry) {
      this.cache.delete(key);
      this.bytes -= entry.bytes;
    }
    return entry?.stream;
  }

  private retain(key: string, stream: SignalStream, before: number): void {
    this.generations += stream.generations - before;
    const bytes = storageBytes(stream);
    if (bytes > maxBytes) throw new Error('One preview stream exceeds the worker memory budget');
    this.cache.set(key, { stream, bytes });
    this.bytes += bytes;
    while (this.cache.size > maxStreams || this.bytes > maxBytes) {
      this.take(this.cache.keys().next().value!);
    }
  }

  /** One bounded turn. The worker can supersede a request between any two calls. */
  prepareStep(req: PreviewRequest): PreviewFrame | undefined {
    const { segmentIndex: index, filterOrigin: origin, spec } = req;
    if (!Number.isSafeInteger(index) || index < 0 ||
        !Number.isSafeInteger(origin) || origin < 0 || origin > Math.max(0, index - 1)) {
      throw new RangeError('Invalid preview segment or forward-filter origin');
    }
    const key = keyFor(req);
    // Reinsert only after success. A failed synthesis may have advanced a controller.
    const cached = this.take(key);
    const before = cached?.generations ?? 0;
    const stream = cached ?? new SignalStream({ ...req.compose, seed: req.seed, state: req.state });
    const ready = cached && stream.alignStep(index, origin, spec);
    const filtered = ready ? stream.filtered(spec) : undefined;
    this.retain(key, stream, before);
    if (!filtered) return undefined;
    return {
      current: labeled(stream.segment, req),
      previous: stream.previous ? labeled(stream.previous, req) : null,
      filtered, stats: this.stats,
    };
  }

  prepare(req: PreviewRequest): PreviewFrame {
    let frame: PreviewFrame | undefined;
    do { frame = this.prepareStep(req); } while (!frame);
    return frame;
  }

  /** Ignore stale prefetch requests without displacing the current stream. */
  warm(req: PreviewRequest): void {
    const key = keyFor(req);
    if (this.cache.get(key)?.stream.segmentIndex !== req.segmentIndex) return;
    const stream = this.take(key)!;
    const before = stream.generations;
    stream.warm(req.spec);
    this.retain(key, stream, before);
  }
}
