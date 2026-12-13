import { scalarValue } from '../core/registry.ts';
import type { FilterSpec } from '../core/filters/hpf.ts';
import type { PreviewCommand, PreviewReply } from './preview-worker.ts';
import { labeled, type PreviewFrame, type PreviewRequest } from './preview-engine.ts';
import { recordingKey } from './recording-key.ts';

type Recipe = Pick<PreviewRequest, 'seed' | 'state' | 'compose'>;
interface Job {
  request: PreviewRequest;
  /** A filter change creates a new view of the same underlying segment. */
  rawKey: string;
  key: string;
}

/** The main thread owns the playhead and one visible snapshot. The worker owns
 * controller state and filter history. Reference, scale and overlays stay local.
 */
export class LivePreview {
  readonly segmentSeconds = scalarValue('display_buffer_s');
  private elapsed = 0;
  private worker: Worker | null = null;
  private serial = 0;
  private job: Job | null = null;
  private snapshot: (Job & { frame: PreviewFrame }) | null = null;
  private waiters: (() => void)[] = [];
  private warmed = false;

  constructor(
    private readonly pending: (roll: boolean) => void,
    private readonly render: (changed: boolean) => void,
    private readonly failed: (error: string) => void,
  ) {}

  get ready() { return !!this.snapshot && this.snapshot.key === this.job?.key; }
  get segmentIndex() { return Math.floor(this.elapsed / this.segmentSeconds); }
  get elapsedS() { return this.elapsed; }
  get positionS() { return this.elapsed % this.segmentSeconds; }
  get frame() {
    if (!this.ready) throw new Error('The requested EEG is still being prepared');
    return this.snapshot!.frame;
  }
  get channels() { return this.frame.current.channels; }
  get previous() { return this.frame.previous; }
  get events() { return this.frame.current.events; }
  get truth() { return this.frame.current.truth; }
  get respirationPhase() { return this.frame.current.respirationPhase; }
  get respirationBelt() { return this.frame.current.respirationBelt; }
  get ecg() { return this.frame.current.ecg; }

  // The selected fitted model may change while an equivalent signal is in flight.
  private publish(frame: PreviewFrame): void {
    const job = this.job!;
    this.snapshot = { ...job, frame: {
      ...frame,
      current: labeled(frame.current, job.request),
      previous: frame.previous ? labeled(frame.previous, job.request) : null,
    } };
  }

  private settle(): void {
    for (const done of this.waiters.splice(0)) done();
  }
  settled(): Promise<void> {
    return this.ready || !this.job ? Promise.resolve() : new Promise(done => this.waiters.push(done));
  }

  private fail(message: string) {
    this.worker?.terminate();
    this.worker = this.job = this.snapshot = null;
    this.failed(message);
    this.settle();
  }

  private send(command: PreviewCommand): void {
    try {
      if (!this.worker) {
        const instance = new Worker(new URL('./signal-worker.ts', import.meta.url), { type: 'module', name: 'preview' });
        this.worker = instance;
        instance.onerror = event => {
          event.preventDefault();
          if (instance === this.worker) this.fail(event.message || 'Unable to load the preview worker');
        };
        instance.onmessageerror = () => {
          if (instance === this.worker) this.fail('Unreadable preview response');
        };
        instance.onmessage = ({ data }: MessageEvent<PreviewReply>) => {
          if (this.worker !== instance || data.id !== this.serial || !this.job) return;
          if ('error' in data) return this.fail(data.error);
          const frame = 'frame' in data ? data.frame :
            { ...this.snapshot!.frame, filtered: data.filtered, stats: data.stats };
          this.publish(frame);
          this.render(true);
          this.settle();
        };
      }
      this.worker.postMessage(command);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  request(recipe: Recipe, spec: FilterSpec, reset = false, roll = false): void {
    if (reset) this.elapsed = 0;
    const segmentIndex = this.segmentIndex;
    const prev = this.job?.request;
    // Changing a filter restarts it at the earliest retained segment, exactly
    // as in SignalStream. Switching model alone inherits the original start.
    const filterOrigin = reset || !prev ? 0 : JSON.stringify(prev.spec) === JSON.stringify(spec)
      ? prev.filterOrigin : Math.max(0, segmentIndex - 1);
    const request = { ...recipe, spec, segmentIndex, filterOrigin };
    const rawKey = recordingKey({ ...recipe, durationS: this.segmentSeconds, reference: 'as-generated' })
      + '/' + segmentIndex;
    const key = JSON.stringify([rawKey, spec, filterOrigin]);
    const last = this.job;
    this.job = { request, rawKey, key };
    if (last?.key !== key) this.warmed = false;
    if (this.ready) {
      if (last?.key !== key) {
        // A → B → A while B was still preparing. Restore the frame immediately.
        this.serial++;
        this.send({ action: 'cancel' });
      }
      this.publish(this.snapshot!.frame);
      this.render(false);
      this.settle();
      return;
    }
    this.pending(roll);
    if (last?.key !== key) {
      this.send({ action: 'prepare', id: ++this.serial, request, filterOnly: this.snapshot?.rawKey === rawKey });
    }
  }

  advance(dt: number, playing = false): void {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('Invalid playhead advance');
    const old = this.segmentIndex;
    this.elapsed += dt;
    const req = this.job?.request;
    if (req && this.segmentIndex !== old) {
      this.request({ seed: req.seed, state: req.state, compose: req.compose }, req.spec, false, playing);
    } else if (playing && req && this.ready && !this.warmed &&
        this.positionS >= this.segmentSeconds * 0.75) { // @lit-ok prefetch in the last quarter of a segment
      this.warmed = true;
      this.send({ action: 'warm', request: req });
    }
  }

  seekTo(positionS: number): void {
    if (!Number.isFinite(positionS)) throw new Error('Invalid playhead position');
    this.elapsed = this.segmentIndex * this.segmentSeconds +
      Math.max(0, Math.min(this.segmentSeconds - 1 / scalarValue('fs'), positionS));
  }
}
