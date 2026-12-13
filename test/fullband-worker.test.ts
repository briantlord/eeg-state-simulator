import { strict as assert } from 'node:assert';
import test from 'node:test';
import { fullRecordPeriodogram } from '../src/render/spectrum.ts';
import { buildFullBandOverview, fullBandComparison, type FullBandOptions } from '../src/ui/fullband.ts';
import {
  createFullBandComputer, type FullBandReply, type FullBandRequest, type FullBandView,
} from '../src/ui/fullband-compute.ts';
import { mountFullBandPanel } from '../src/ui/fullband-panel.ts';

const options: FullBandOptions = {
  seed: 7, state: 'n2', durationS: 120, reference: 'average', compose: { spectralModel: 'adaptive-v7' },
};

test('worker transfers only Fz and visible power bins, retaining one reusable recording', () => {
  const stages: boolean[] = [], views: FullBandView[] = [];
  const compute = createFullBandComputer((reply, transfer) => {
    // Real transfer semantics detach the sender's buffers, exposing accidental
    // transfers of a retained lead when the next montage is requested.
    const message = structuredClone(reply, { transfer });
    if (message.type === 'error') throw new Error(message.message);
    if (message.type === 'measuring') stages.push(message.synthesized);
    if (message.type === 'ready') {
      assert.equal(transfer.length, 6);
      for (const buffer of transfer as ArrayBuffer[]) assert.equal(buffer.byteLength, 0);
      views.push(message.view);
    }
  });
  compute({ id: 1, options });
  compute({ id: 2, options: { ...options, reference: 'as-generated' } });
  compute({ id: 3, options: { ...options, compose: { spectralModel: 'individual-v8' } } });
  assert.deepEqual(stages, [true, false, false]);
  assert.deepEqual(views[0], views[2]);
  assert.notDeepEqual(views[0]!.overviewRaw, views[1]!.overviewRaw);

  const record = buildFullBandOverview(options);
  const reference = fullBandComparison(record, 'Fz')!;
  const view = views[0]!;
  const i = record.labels.indexOf('Fz');
  assert.deepEqual(view.overviewRaw, record.overviewRaw[i]);
  assert.deepEqual(view.overviewHighPassed, record.overviewHighPassed[i]);
  assert.equal(view.startS, reference.startS);
  assert.equal(view.endS, reference.endS);
  assert.equal(view.spectrum.resolvedFromHz, reference.resolutionHz);
  assert.ok(!('raw' in view.spectrum) && !('filtered' in view.spectrum));
  const { rawPsd, filtPsd, fMin, fMax } = view.spectrum;
  for (const [signal, actual] of [[reference.raw, rawPsd], [reference.filtered, filtPsd!]] as const) {
    const expected = fullRecordPeriodogram(signal, record.fs);
    const visible = (_: number, idx: number) =>
      expected.freqs[idx]! >= Math.max(fMin, reference.resolutionHz) && expected.freqs[idx]! <= fMax;
    assert.deepEqual(actual.freqs, expected.freqs.filter(visible));
    assert.deepEqual(actual.power, expected.power.filter(visible));
    assert.equal(actual.power.buffer.byteLength, actual.power.byteLength);
    assert.ok(actual.power.length < expected.power.length);
  }
  compute({ id: 4, options: { ...options, seed: 8 } });
  compute({ id: 5, options });
  assert.deepEqual(stages, [true, false, false, true, true]);
  assert.deepEqual(views[4], views[0]);
});

test('panel ignores superseded replies, coalesces in-flight edits and can retry after failure', t => {
  const workers: FakeWorker[] = [];
  class FakeWorker {
    requests: FullBandRequest[] = [];
    stopped = false;
    onmessage!: (event: { data: FullBandReply }) => void;
    constructor() { workers.push(this); }
    postMessage(request: FullBandRequest) { this.requests.push(request); }
    terminate() { this.stopped = true; }
    deliver(data: FullBandReply) { this.onmessage({ data }); }
  }
  const host = Object.assign(new EventTarget(), { dataset: {} as Record<string, string>, open: false });
  const status = { textContent: '' };
  const trace = { hidden: false }, spectrum = { hidden: false };
  const els: Record<string, unknown> = {
    fullband: host, 'fullband-status': status, 'fullband-trace': trace, 'fullband-spectrum': spectrum,
  };
  const win = new EventTarget();
  for (const [key, value] of Object.entries({
    window: win, Worker: FakeWorker, document: { getElementById: (id: string) => els[id] },
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  let current = options, causal = false;
  const panel = mountFullBandPanel(() => current, () => causal);
  assert.equal(workers.length, 0);
  host.open = true;
  host.dispatchEvent(new Event('toggle'));
  const first = workers[0]!;
  const id = first.requests[0]!.id;
  current = { ...current, reference: 'laplacian' };
  panel.invalidate();
  current = { ...current, reference: 'linked-mastoid' };
  panel.invalidate();
  win.dispatchEvent(new Event('resize'));
  assert.equal(first.requests.length, 1);
  first.deliver({ id, type: 'measuring', synthesized: true, retainedBytes: 200 });
  // A stale result must never be painted. No canvas implementation is available here.
  first.deliver({ id, type: 'ready', view: {} as FullBandView });
  assert.equal(first.requests[1]!.options.reference, 'linked-mastoid');
  assert.equal(host.dataset['synthesisCount'], '1');
  assert.equal(host.dataset['busy'], 'true');
  assert.equal(host.dataset['recordKey'], undefined);
  first.deliver({ id, type: 'error', message: 'obsolete' });
  assert.equal(first.stopped, false);
  current = { ...current, seed: 11 };
  panel.invalidate();
  assert.ok(first.stopped);
  first.deliver({ id: first.requests[1]!.id, type: 'error', message: 'superseded' });
  assert.equal(workers.length, 2);
  assert.equal(host.dataset['busy'], 'true');
  causal = true;
  panel.invalidate();
  assert.ok(workers[1]!.stopped);
  assert.match(status.textContent, /unavailable in causal mode/);
  causal = false;
  panel.invalidate();
  workers[2]!.deliver({ id: workers[2]!.requests[0]!.id, type: 'error', message: 'test error' });
  assert.ok(workers[2]!.stopped);
  assert.match(status.textContent, /test error/);
  assert.ok(trace.hidden && spectrum.hidden);
  assert.equal(host.dataset['busy'], 'false');
  host.open = false;
  host.dispatchEvent(new Event('toggle'));
  host.open = true;
  host.dispatchEvent(new Event('toggle'));
  assert.equal(workers.length, 4);
  host.open = false;
  host.dispatchEvent(new Event('toggle'));
  assert.ok(workers[3]!.stopped);
  assert.equal(host.dataset['busy'], 'false');
});
