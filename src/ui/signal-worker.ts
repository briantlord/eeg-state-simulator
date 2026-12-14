import { createFullBandComputer, type FullBandRequest } from './fullband-compute.ts';
import { serveFixed } from './fixed-worker.ts';
import { servePreview } from './preview-worker.ts';

import { serveMixer } from '../mixer/engine.ts';

import { serveLab } from '../lab/engine.ts';

// Five independent workers share a hashed script. Fixed and continuous
// views start on demand and can be canceled without losing live history.
const port = self as unknown as Pick<Worker, 'postMessage' | 'onmessage'>;
if (self.name === 'lab') {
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
