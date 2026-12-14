import assert from 'node:assert/strict';
import { test } from 'node:test';
import { magnitudeSpectrum } from '../src/core/dsp/fft.ts';
import { composeState } from '../src/core/generators/compose.ts';
import { rms } from '../src/core/generators/infraslow.ts';
import { ALL_CHANNELS } from '../src/core/generators/projection.ts';
import { releasedOptions } from '../src/core/release.ts';
import { ecg, emg } from '../src/mixer/artifacts/physiology.ts';
import { FS, N, type Signals } from '../src/mixer/model.ts';

const seed = 1907;
const settings = { rate: 8, duration: 650, side: 0, uv: 25 };
const lead = (signals: Signals, name: string) => signals[ALL_CHANNELS.indexOf(name)]!;
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);

test('EMG spans are reproducible, reserved at maximum duration and silent elsewhere', () => {
  const hot = { ...settings, rate: 24, duration: 2000 };
  const long = emg(seed, hot);
  const short = emg(seed, { ...hot, duration: 100 });
  assert.equal(long.spans.length, 12);
  assert.deepEqual(long.spans.map(s => s.start), short.spans.map(s => s.start));
  assert.deepEqual(long, emg(seed, hot));
  assert.notDeepEqual(long.signals[0], emg(seed + 1, hot).signals[0]);
  for (const [track, width] of [[long, FS * 2], [short, Math.round(FS / 10)]] as const) {
    let previous = 0;
    for (const { start, end } of track.spans) {
      assert.ok(start >= previous && end <= N && end - start === width);
      for (const row of track.signals) assert.ok(row.subarray(previous, start).every(v => v === 0));
      for (const temple of ['T3', 'T4']) close(rms(lead(track.signals, temple).subarray(start, end)), hot.uv);
      previous = end;
    }
    for (const row of track.signals) assert.ok(row.subarray(previous).every(v => v === 0));
  }
});

test('EMG is broadband, spatially local and preserves the opposite stream when balance changes', () => {
  const base = emg(seed, settings);
  const right = emg(seed, { ...settings, side: 100 });
  const left = emg(seed, { ...settings, side: -100 });
  assert.deepEqual(right.spans, base.spans);
  assert.deepEqual(lead(right.signals, 'T4'), lead(base.signals, 'T4'));
  assert.deepEqual(lead(left.signals, 'T3'), lead(base.signals, 'T3'));
  assert.equal(rms(lead(right.signals, 'T3')), 0);
  const temple = lead(right.signals, 'T4');
  assert.ok(rms(temple) > 5 * rms(lead(right.signals, 'Cz')));
  const mastoid = lead(right.signals, 'A2');
  const dot = temple.reduce((sum, x, i) => sum + x * mastoid[i]!, 0);
  const correlation = dot / N / rms(temple) / rms(mastoid);
  assert.ok(correlation > 0.9 && correlation < 1);
  const padded = new Float64Array(2 ** Math.ceil(Math.log2(N)));
  padded.set(temple);
  let total = 0, low = 0, high = 0;
  for (const [bin, amplitude] of magnitudeSpectrum(padded).entries()) {
    const hz = bin * FS / padded.length;
    total += amplitude ** 2;
    if (hz >= 20 && hz < 55) low += amplitude ** 2;
    if (hz >= 55 && hz < 96) high += amplitude ** 2;
  }
  assert.ok((low + high) / total > 0.9 && Math.min(low, high) / total > 0.25);
});

test('ECG pickup follows the actual PQRST signal and R markers, with signed axis and no delay wrap', () => {
  const { ecg: wave, rPeaks } = composeState(seed, 'n2', N, FS, releasedOptions());
  const original = wave.slice();
  const p = { uv: 15, axis: 0, delay: 0 };
  const pickup = ecg(wave, rPeaks, p);
  const max = Math.max(...wave.map(Math.abs));
  const a1 = lead(pickup.signals, 'A1'), a2 = lead(pickup.signals, 'A2');
  for (let i = 0; i < N; i++) {
    close(a1[i]!, -a2[i]!);
    close(a2[i]!, wave[i]! * p.uv / max);
  }
  const delayed = ecg(wave, rPeaks, { ...p, delay: 150 });
  const offset = Math.round(0.15 * FS);
  assert.deepEqual(delayed.spans, rPeaks.map(t => Math.round(t * FS) + offset)
    .filter(start => start < N).map(start => ({ start, end: start + 1 })));
  assert.ok(delayed.spans.length > 0);
  for (const [c, row] of delayed.signals.entries()) {
    assert.ok(row.subarray(0, offset).every(v => v === 0));
    assert.deepEqual(row.subarray(offset), pickup.signals[c]!.subarray(0, N - offset));
  }
  const rotated = ecg(wave, rPeaks, { ...p, axis: 90 });
  assert.ok(rms(lead(rotated.signals, 'T4')) < 1e-10);
  assert.ok(rms(lead(rotated.signals, 'Fp2')) > 0);
  assert.deepEqual(wave, original);
});
