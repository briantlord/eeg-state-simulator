import { createFullBandComputer, type FullBandRequest } from './fullband-compute.ts';
import { serveFixed } from './fixed-worker.ts';
import { servePreview } from './preview-worker.ts';
import { createMixer, serveMixer, type Reply as MixerReply } from '../mixer/engine.ts';
import { createLab, serveLab, type Response as LabResponse } from '../lab/engine.ts';
import { serveCompare } from '../compare/engine.ts';
import { serveProject } from '../studio/files.ts';
import type { StudioReply, StudioRequest } from './worker-client.ts';

function serveStudio(port: Pick<Worker, 'postMessage' | 'onmessage'>) {
  // Share one separated-source mixer cache across Compose, Inspect, and Process.
  const render = createMixer();
  const runLab = createLab(render);
  port.onmessage = ({ data }: MessageEvent<StudioRequest>) => {
    const { channel, id } = data;
    if (channel === 'lab') {
      const { revision, experiment } = data.payload;
      try {
        const payload: LabResponse = { revision, result: runLab(experiment) };
        port.postMessage({ channel, id, payload } satisfies StudioReply);
      } catch (err) {
        const payload: LabResponse = { revision, error: err instanceof Error ? err.message : 'Processing failed.' };
        port.postMessage({ channel, id, payload } satisfies StudioReply);
      }
      return;
    }
    const { revision, recipe, selected } = data.payload;
    try {
      const result = render(recipe, selected);
      const transfer = [...result.mix, ...result.source, ...result.original].map(row => row.buffer);
      const payload: MixerReply = { revision, result };
      port.postMessage({ channel, id, payload } satisfies StudioReply, transfer);
    } catch (err) {
      const payload: MixerReply = { revision, error: err instanceof Error ? err.message : 'Source rendering failed.' };
      port.postMessage({ channel, id, payload } satisfies StudioReply);
    }
  };
}

// Independent workers share one hashed script. Preview stays isolated for smooth scrolling;
// Compose, Inspect, and Process share the 'studio' worker cache.
const port = self as unknown as Pick<Worker, 'postMessage' | 'onmessage'>;
if (self.name === 'studio') {
  serveStudio(port);
} else if (self.name === 'project') {
  serveProject(port);
} else if (self.name === 'compare') {
  serveCompare(port);
} else if (self.name === 'lab') {
  serveLab(port);
} else if (self.name === 'mixer') {
  serveMixer(port);
} else if (self.name === 'preview') {
  servePreview(port);
} else if (self.name === 'fixed') {
  serveFixed(port);
} else if (self.name === 'continuous') {
  const compute = createFullBandComputer((reply, transfer) => port.postMessage(reply, transfer));
  port.onmessage = ({ data }: MessageEvent<FullBandRequest>) => compute(data);
} else {
  throw new Error('Unknown EEG worker role');
}
