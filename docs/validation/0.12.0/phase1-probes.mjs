/** Deterministic checks on released, unreferenced synthesis and the clinical display path. */
import { createCardiacState, synthesizeEcg, synthesizeEcgChunk } from '../../../src/core/generators/cardiac.ts';
import { createRespiratoryState, synthesizeRespiration, synthesizeRespirationChunk } from '../../../src/core/generators/respiration.ts';
import { composeState } from '../../../src/core/generators/compose.ts';
import { applyWaveformShape } from '../../../src/core/generators/oscillations.ts';
import { releasedOptions } from '../../../src/core/release.ts';
import { scalarValue, uiDomain } from '../../../src/core/registry.ts';
import { applyFilterChain, chainMagnitude, filterSettlingSamples, filterInterval } from '../../../src/core/filters/hpf.ts';
import { SignalStream } from '../../../src/ui/stream.ts';
import { applyReference } from '../../../src/analysis/referencing.ts';
import { modelFingerprint } from '../../../src/io/provenance.ts';

const fs = scalarValue('fs'), seed = 20260728;
const rms = x => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const tone = (n, hz, phase = 0, offset = 0) =>
  Float64Array.from({length: n}, (_, i) => Math.sin(2 * Math.PI * hz * ((i - offset) / fs) + phase));

const alpha = [30, 90, 120, 300, 600].map(durationS => {
  const x = tone(durationS * fs, 10), before = x.slice();
  applyWaveformShape(x, {triangularity: scalarValue('alpha_shape_triangularity'),
                         riseDecaySymmetry: scalarValue('alpha_shape_rdsym')});
  let i = x.length;
  while (i && x[i-1] === before[i-1]) i--;
  return {durationS, untouchedSuffixS: (x.length - i) / fs};
});

const spec = {highpassHz: scalarValue('hpf_default'), lowpassHz: uiDomain('filter_ui_range').hi,
              type: 'zeroPhase', order: scalarValue('filter_order')};
const n = 90 * fs, margin = filterSettlingSamples(spec, fs), frequencyHz = 0.008;
function ratio(pad, phase) {
  const x = tone(n + 2 * pad, frequencyHz, phase, pad);
  return rms(applyFilterChain(x, spec, fs).slice(pad, pad+n)) / rms(x.slice(pad, pad+n));
}
const stream = new SignalStream({seed, state: 'n3'});
stream.filtered(spec);
stream.advance(91);
const display = stream.filtered(spec);
function join(left, right) {
  const ref = x => applyReference(x, 'linked-mastoid').channels;
  const a = ref(left), b = ref(right);
  const steps = b.map((ch,i) => Math.abs(ch[0] - a[i].at(-1)));
  return {maxUv: Math.max(...steps), rmsUv: rms(steps)};
}
const filter = {
  spec, frequencyHz, steadyState: chainMagnitude(spec, frequencyHz, fs), marginS: margin / fs,
  standalone: {sine: ratio(0,0), cosine: ratio(0,Math.PI/2)},
  guarded: {sine: ratio(margin,0), cosine: ratio(margin,Math.PI/2)},
  rawJoin: join(stream.previous.channels, stream.channels),
  displayedJoin: join(display.previous, display.current), displayIntervalSamples: display.interval,
  comparison: [120,300,600].map(durationS => {
    const {start,end} = filterInterval(durationS * fs, {...spec, highpassHz: 0.1, lowpassHz: 0.8}, fs);
    return {durationS, startS: start / fs, endS: end / fs, binSpacingHz: fs / (end - start)};
  }),
};

const ecgSeed = 339;
const whole = synthesizeEcg(ecgSeed, 'n2', synthesizeRespiration(ecgSeed, 2*n, 'n2', fs), fs);
const r1 = synthesizeRespirationChunk(createRespiratoryState(ecgSeed, 'n2', fs), n);
const r2 = synthesizeRespirationChunk(r1.state, n);
const e1 = synthesizeEcgChunk(createCardiacState(ecgSeed, 'n2', fs), r1.result);
const e2 = synthesizeEcgChunk(e1.state, r2.result);
const ecg = {seed: ecgSeed, splitS: n / fs, maxSecondChunkErrorUv:
  e2.result.ecg.reduce((m,v,i) => Math.max(m,Math.abs(v-whole.ecg[i+n])),0)};

const isf = composeState(seed, 'n3', 30 * fs, fs, releasedOptions()).truth.infraSlow;
const {realizedBandPowerUv2, realizedBandCrossTermUv2, realizedAdditiveMeanSquareUv2,
       realizedAdditiveRmsUv} = isf.sourceModes[0];
const n3 = {durationS: 30, firstMode: {realizedBandPowerUv2, realizedBandCrossTermUv2,
  realizedAdditiveMeanSquareUv2, realizedAdditiveRmsUv},
  modulation: isf.modulation.map(({targetSource,targetModeIds,driverModeIds,realizedGainRms}) =>
    ({targetSource,targetModeIds,driverModeIds,realizedGainRms}))};
console.log(JSON.stringify({fingerprint: modelFingerprint(), fs, seed, alpha, filter, ecg, n3}, (key, value) => {
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Nonfinite result for ' + key);
  return value;
}, 2));
