/**
 * Shared worker factory and multiplexed Studio worker client.
 *
 * Every background role loads the single `signal-worker.ts` module script so Vite emits one
 * hashed worker bundle (required by both same-origin hosting and `tools/build/standalone.mjs`).
 * Compose, Inspect, and Process share one persistent `'studio'` worker so they reuse a single
 * separated-source cache instead of re-synthesizing ~52 MiB recording banks on every tab switch.
 */
import type { Command as MixerCommand, Reply as MixerReply } from '../mixer/engine.ts';
import type { Request as LabRequest, Response as LabResponse } from '../lab/engine.ts';

export type WorkerRole = 'preview' | 'continuous' | 'fixed' | 'studio' | 'mixer' | 'lab' | 'compare' | 'project';

export function spawnWorker(role: WorkerRole): Worker {
  return new Worker(new URL('./signal-worker.ts', import.meta.url), { name: role, type: 'module' });
}

export type StudioRequest =
  | { channel: 'mixer'; id: number; payload: MixerCommand }
  | { channel: 'inspect'; id: number; payload: MixerCommand }
  | { channel: 'lab'; id: number; payload: LabRequest };

export type StudioReply =
  | { channel: 'mixer'; id: number; payload: MixerReply }
  | { channel: 'inspect'; id: number; payload: MixerReply }
  | { channel: 'lab'; id: number; payload: LabResponse };

type Channel = StudioRequest['channel'];
type PayloadFor<C extends Channel> = Extract<StudioRequest, { channel: C }>['payload'];
type ReplyFor<C extends Channel> = Extract<StudioReply, { channel: C }>['payload'];

interface Pending {
  onReply: (reply: unknown) => void;
  onFail: (message: string) => void;
}

/** Shared Studio worker client multiplexing Compose, Inspect, and Process over one worker. */
class StudioWorkerClient {
  private worker: Worker | null = null;
  private serial = 0;
  private readonly inflight = new Map<number, Pending>();

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const current = spawnWorker('studio');
    this.worker = current;
    const failAll = (message: string) => {
      if (this.worker !== current) return;
      this.worker.terminate();
      this.worker = null;
      const pending = [...this.inflight.values()];
      this.inflight.clear();
      for (const item of pending) item.onFail(message);
    };
    current.onerror = () => failAll('Studio worker failed. Retry to restart.');
    current.onmessageerror = () => failAll('Unreadable Studio worker response.');
    current.onmessage = ({ data }: MessageEvent<StudioReply>) => {
      if (this.worker !== current) return;
      const entry = this.inflight.get(data.id);
      if (!entry) return;
      this.inflight.delete(data.id);
      entry.onReply(data.payload);
    };
    return current;
  }

  /** Send one request on a named channel. Returns a ticket that can be discarded or hard-canceled. */
  send<C extends Channel>(
    channel: C,
    payload: PayloadFor<C>,
    onReply: (reply: ReplyFor<C>) => void,
    onFail: (message: string) => void,
  ): number {
    const id = ++this.serial;
    this.inflight.set(id, { onReply: onReply as (r: unknown) => void, onFail });
    try {
      const worker = this.ensure();
      worker.postMessage({ channel, id, payload } as StudioRequest);
    } catch (error) {
      // Let the caller store its ticket before a failure can trigger another send.
      queueMicrotask(() => {
        if (this.inflight.delete(id)) onFail(error instanceof Error ? error.message : 'Studio worker unavailable.');
      });
    }
    return id;
  }

  /** Ignore a pending response without tearing down the shared worker cache. */
  discard(id: number | undefined): void {
    if (id !== undefined) this.inflight.delete(id);
  }

  /** Interrupt the caller's work without invoking its own failure handler.
   * Preserve any other channel's active requests when they share this worker. */
  cancel(id: number | undefined): void {
    if (id === undefined || !this.inflight.delete(id) || this.inflight.size) return;
    const current = this.worker;
    this.worker = null;
    current?.terminate();
  }
}

export const studioWorker = new StudioWorkerClient();
