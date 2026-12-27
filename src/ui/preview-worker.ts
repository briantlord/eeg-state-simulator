/** Keep previews independent of the continuous worker. A long record must never
 * delay a segment roll, a filter edit, or a control on the clinical display.
 */
import { PreviewEngine, type PreviewRequest, type PreviewFrame } from './preview-engine.ts';

export type PreviewCommand =
  | { action: 'prepare'; id: number; request: PreviewRequest; filterOnly: boolean }
  | { action: 'cancel' }
  | { action: 'warm'; request: PreviewRequest };
export type PreviewReply =
  | { id: number; error: string }
  | { id: number; frame: PreviewFrame }
  | { id: number; filtered: PreviewFrame['filtered']; stats: PreviewFrame['stats'] };

export function servePreview(port: Pick<Worker, 'postMessage' | 'onmessage'>): void {
  const engine = new PreviewEngine();
  let pending: Extract<PreviewCommand, { action: 'prepare' }> | null = null;
  let scheduled = false;

  function schedule(): void {
    if (scheduled) return;
    scheduled = true;
    // Yield after each replay segment so a more recent request can supersede it.
    setTimeout(() => {
      scheduled = false;
      if (!pending) return;
      const { id, request, filterOnly } = pending;
      let reply: PreviewReply;
      try {
        const frame = engine.prepareStep(request);
        if (!frame) return schedule();
        // This is a structured clone. The worker retains the original arrays for
        // filter and controller continuity. Filter edits need no copy of raw EEG.
        reply = filterOnly ? { id, filtered: frame.filtered, stats: frame.stats } : { id, frame };
      } catch (error) {
        reply = { id, error: error instanceof Error ? error.message : String(error) };
      }
      pending = null;
      port.postMessage(reply);
    }, 0);
  }

  port.onmessage = ({ data }: MessageEvent<PreviewCommand>) => {
    if (data.action === 'cancel') pending = null;
    else if (data.action === 'prepare') {
      pending = data;
      schedule();
    } else if (!pending) {
      // The visible frame has already been delivered. Preparation of the next
      // segment never commits a new playhead or changes the visible settings.
      try {
        engine.warm(data.request);
      } catch {
        // Speculative work cannot invalidate a published frame. A failed entry
        // was removed before warming. The next explicit request retries from
        // scratch and reports any persistent error through its own request id.
      }
    }
  };
}
