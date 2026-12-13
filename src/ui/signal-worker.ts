import { createFullBandComputer, type FullBandRequest } from './fullband-compute.ts';
import { servePreview } from './preview-worker.ts';

// Two independent workers can load the same hashed script. The continuous
// worker starts lazily and can be terminated without losing preview history.
const port = self as unknown as Pick<Worker, 'postMessage' | 'onmessage'>;
if (self.name === 'preview') {
  servePreview(port);
} else if (self.name === 'continuous') {
  const compute = createFullBandComputer((reply, transfer) => port.postMessage(reply, transfer));
  port.onmessage = ({ data }: MessageEvent<FullBandRequest>) => compute(data);
} else {
  throw new Error('Unknown EEG worker role');
}
