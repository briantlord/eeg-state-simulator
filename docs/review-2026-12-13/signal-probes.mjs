/** Read-only probes for EEG State Simulator 1c226a2. Run with Node strip-types. */
import { createCardiacState, synthesizeEcg, synthesizeEcgChunk } from '../../src/core/generators/cardiac.ts';
import { createRespiratoryState, synthesizeRespiration, synthesizeRespirationChunk } from '../../src/core/generators/respiration.ts';
import { composeState, releasedInfraSlowTemporalConfig } from '../../src/core/generators/compose.ts';
import { ALL_CHANNELS, weightsFor } from '../../src/core/generators/projection.ts';
import { applyWaveformShape } from '../../src/core/generators/oscillations.ts';
import { releasedOptions } from '../../src/core/release.ts';
import { scalarValue, uiDomain } from '../../src/core/registry.ts';
import { bandpassSections, filtfilt } from '../../src/core/dsp/biquad.ts';
import { applyFilterChain, chainMagnitude } from '../../src/core/filters/hpf.ts';
import { SignalStream } from '../../src/ui/stream.ts';
import { bandAmplitudeHarmonic, respiratoryCoupling } from '../../src/analysis/coupling.ts';
import { applyReference } from '../../src/analysis/referencing.ts';
import { aasmN3 } from '../../src/analysis/aasm.ts';

const fs = scalarValue('fs'), seed = 20260728;
const rms = x => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const tone = (duration, hz, phase = 0, start = 0) =>
  Float64Array.from({length: duration * fs}, (_,i) => Math.sin(2*Math.PI*hz*(i/fs + start) + phase));

// Compare the existing envelope statistic to ordinary least squares on the same envelope.
// Centering the response AND both predictors yields the slopes in a model with intercept.
function fittedDepth(x, phase) {
  const y = x.slice();
  filtfilt(y, bandpassSections(8, 12, fs, scalarValue('filter_order')));
  const n = y.length, half = Math.round(fs / 4) >> 1;
  const energy = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) energy[i+1] = energy[i] + y[i] ** 2;
  let c = 0, s = 0, a = 0, cc = 0, ss = 0, cs = 0, ca = 0, sa = 0;
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i-half), hi = Math.min(n, i+half+1);
    const C = Math.cos(phase[i]), S = Math.sin(phase[i]);
    const A = Math.sqrt((energy[hi] - energy[lo]) / (hi-lo));
    c += C; s += S; a += A; cc += C*C; ss += S*S; cs += C*S; ca += C*A; sa += S*A;
  }
  cc -= c*c/n; ss -= s*s/n; cs -= c*s/n; ca -= c*a/n; sa -= s*a/n;
  const det = cc*ss - cs*cs;
  if (det <= 0) throw new Error('Insufficient phase support');
  const bc = (ss*ca-cs*sa)/det, bs = (cc*sa-cs*ca)/det;
  return Math.hypot(bc,bs) / ((a-bc*c-bs*s)/n);
}

for (const state of ['wake_ec','n2','n3']) {
  const x = tone(300, 10);
  const {phase} = synthesizeRespiration(seed, x.length, state, fs);
  console.log('Null', state, {
    existing: bandAmplitudeHarmonic(x, phase, 8, 12, fs).depth,
    regression: fittedDepth(x, phase),
    dcMicrovolts: respiratoryCoupling(new Float64Array(x.length).fill(1), phase),
  });
}

const filter = {highpassHz:scalarValue('hpf_default'), lowpassHz:uiDomain('filter_ui_range').hi,
                type:'zeroPhase', order:scalarValue('filter_order')};
const apply = x => applyFilterChain(x, filter, fs);
const slow = tone(90, .008);
console.log('Default filter', filter, {
  stationary:chainMagnitude(filter,.008,fs),
  finiteSine:rms(apply(slow))/rms(slow),
  finiteCosine:rms(apply(tone(90,.008,Math.PI/2)))/rms(tone(90,.008,Math.PI/2)),
  context:rms(apply(tone(1290,.008,0,-600)).slice(600*fs,690*fs))/rms(slow),
});
const stream = new SignalStream({seed,state:'n3'});
stream.advance(91);
for (const [label, f] of [['raw', x => x], ['filtered', apply]]) {
  const ref = x => applyReference(x.map(f),'linked-mastoid').channels;
  const left = ref(stream.previous.channels), right = ref(stream.channels);
  const jumps = right.map((ch,i) => Math.abs(ch[0]-left[i].at(-1)));
  console.log('Seam',label,'max and RMS microvolts',Math.max(...jumps),rms(jumps));
}

for (const seconds of [30,90,120,300,600]) {
  const x = tone(seconds,10), before = x.slice();
  applyWaveformShape(x, {triangularity:scalarValue('alpha_shape_triangularity'),
                         riseDecaySymmetry:scalarValue('alpha_shape_rdsym')});
  let i = x.length;
  while (i && x[i-1] === before[i-1]) i--;
  console.log('Alpha',seconds,'seconds, untouched suffix in seconds',(x.length-i)/fs);
}

const shortSeed = 339, half = 90*fs;
const resp = synthesizeRespiration(shortSeed, 2*half, 'n2', fs);
const whole = synthesizeEcg(shortSeed, 'n2', resp, fs);
const r1 = synthesizeRespirationChunk(createRespiratoryState(shortSeed,'n2',fs),half);
const r2 = synthesizeRespirationChunk(r1.state,half);
const e1 = synthesizeEcgChunk(createCardiacState(shortSeed,'n2',fs),r1.result);
const e2 = synthesizeEcgChunk(e1.state,r2.result);
console.log('ECG maximum absolute error in second chunk, microvolts',
  e2.result.ecg.reduce((m,v,i) => Math.max(m,Math.abs(v-whole.ecg[i+half])),0));
console.log('Cz fast template weight',weightsFor('spindle_fast')[ALL_CHANNELS.indexOf('Cz')]);
const n3 = composeState(seed,'n3',30*fs,fs,releasedOptions());
const isf = n3.truth.infraSlow, mix = releasedInfraSlowTemporalConfig().isf1VarianceFraction;
const reported = isf.sourceModes[0].realizedBandPowerUv2;
console.log('N3', {rhythms:n3.truth.oscillations.map(x=>x.generator),
  gainTargets:isf.modulation.map(x=>x.targetSource),mix,reported,
  weighted:[mix*reported[0],(1-mix)*reported[1]]});
for (const seconds of [30,60,90,180,300]) {
  const run = composeState(seed,'n3',seconds*fs,fs,releasedOptions({infraSlowModulation:false}));
  const scored = aasmN3(run.channels.map(x=>x.slice(0,30*fs)),ALL_CHANNELS,fs);
  console.log('Requested seconds, first epoch C3-A2 occupancy', seconds, scored.fraction);
}
