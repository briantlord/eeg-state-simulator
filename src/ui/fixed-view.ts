/** Viewport state is independent of the sample interval used for analysis. */
import type { FixedComparison } from '../analysis/fixed-comparison.ts';
import { drawFixedSpectrum, drawFixedTraces, traceSampleAt } from '../render/fixed-plots.ts';
import type { ComparisonReport } from './fixed-export.ts';

export const fixedElement = <T extends HTMLElement = HTMLElement>(name: string) =>
  document.getElementById('fixed-' + name) as T;
export const input = (name: string) => fixedElement<HTMLInputElement>(name);
export const select = (name: string) => fixedElement<HTMLSelectElement>(name);

const set = (name: string, text: string) => { fixedElement(name).textContent = text; };
const fmt = (v: number | null) => v === null ? 'unavailable' : v.toFixed(3); // @lit-ok readout precision
const timeLabel = (s: number) => Number(s.toFixed(3)); // @lit-ok approximate times, sample indices remain exact
const hz = (v: number | null) => v === null ? 'DC' : v + ' Hz';

function describe(data: FixedComparison, report: ComparisonReport) {
  const { a, b, start, end, fs } = data;
  const { recording, spec, estimators } = report;
  const seconds = (end - start) / fs;
  const range = fixedElement('support').firstElementChild as HTMLElement;
  range.style.marginLeft = (100 * start / recording.sampleCount) + '%'; // @lit-ok percentages
  range.style.width = (100 * (end - start) / recording.sampleCount) + '%'; // @lit-ok percentages
  set('bounds', `Shared samples [${start}, ${end}) · ${end - start} samples · ` +
    `${timeLabel(start / fs)}–${timeLabel(end / fs)} s · Filters exclude ${a.margin} (A) and ${b.margin} (B) samples per edge.`);
  set('trace-title', `${spec.channel} · ${spec.reference}`);
  set('a', fmt(a.recoveredUv));
  set('b', fmt(b.recoveredUv));
  const diff = b.recoveredUv - a.recoveredUv;
  set('diff', (diff > 0 ? '+' : '') + fmt(diff));
  set('caution', (seconds < 30 ? 'Short interval. Estimates can be unstable. ' : '') + // @lit-ok teaching caution, seconds
    'A phase fit includes background activity. It can exceed the movement signal or persist with movement off.');
  set('injection', `Before filtering, the isolated movement signal contributes ${fmt(data.injectedUv)} µV at this lead and reference.`);
  set('isolated', `After filtering · A  ${fmt(a.isolatedUv)} µV   /   B  ${fmt(b.isolatedUv)} µV`);
  set('chi', `Estimated χ modulation · A  ${fmt(a.chi)}   /   B  ${fmt(b.chi)}`);
  set('chi-input', `Injected source depth  ${fmt(data.chiDepth)}. Spatial mixing and windowing change what reaches this scalp estimate.`);
  const { bandHz, windowS } = estimators.chi;
  set('chi-method', `The phase fit uses ${bandHz.lo}–${bandHz.hi} Hz slopes from ${windowS} s windows. χ is dimensionless. The filter can alter this estimate directly, especially inside the fitted band.`);
  set('resolution', `One Hann periodogram per arm over ${timeLabel(seconds)} s. Nominal resolution ` +
    estimators.spectrum.resolutionHz.toPrecision(3) + ' Hz. The cursor changes only the trace view.'); // @lit-ok precision
  const legend = fixedElement('legend');
  legend.replaceChildren();
  for (const [key, text] of [['a', 'A  ' + hz(a.highpassHz)], ['b', 'B  ' + hz(b.highpassHz)]] as const) {
    const item = document.createElement('span');
    item.className = 'fx-' + key;
    item.textContent = text;
    legend.append(item);
  }
}

export function mountFixedView() {
  const host = fixedElement('results');
  const canvas = fixedElement<HTMLCanvasElement>('traces');
  const spectrum = fixedElement<HTMLCanvasElement>('spectrum');
  const cursor = input('cursor');
  let data: FixedComparison | undefined;
  let start = 0;
  let end = 0;
  let lastRecord = '';

  function draw(recenter = true) {
    if (!data || !canvas.clientWidth) return;
    const sample = cursor.valueAsNumber;
    const length = Math.min(data.end - data.start, data.fs * Number(select('window').value));
    if (recenter || sample < start || sample >= end) {
      start = Math.max(data.start, Math.min(data.end - length, sample - Math.floor(length / 2)));
      end = start + length;
    }
    const sensitivity = Number(select('scale').value);
    drawFixedTraces(canvas, data, { start, end, cursor: sample, sensitivity });
    const i = sample - data.start;
    const time = sample / data.fs;
    set('point', `Sample ${sample} · ${time.toFixed(3)} s · A ${fmt(data.a.samples[i]!)} µV · ` + // @lit-ok precision
      `B ${fmt(data.b.samples[i]!)} µV · Belt ${fmt(data.belt[i]!)} a.u.`);
    cursor.setAttribute('aria-valuetext', `Sample ${sample}, ${time} seconds`);
  }

  function redraw() {
    if (data && canvas.clientWidth) {
      draw();
      drawFixedSpectrum(spectrum, data);
    }
  }

  function reveal() {
    const hide = !input('reveal').checked;
    fixedElement('truth').hidden = hide;
    fixedElement('chi-input').hidden = hide;
    fixedElement('predict').hidden = !hide;
  }
  input('reveal').addEventListener('change', reveal);
  select('window').addEventListener('change', () => draw());
  select('scale').addEventListener('change', () => draw(false));
  cursor.addEventListener('input', () => draw());
  canvas.addEventListener('pointerdown', e => {
    if (!data) return;
    cursor.valueAsNumber = traceSampleAt(canvas, e.offsetX, start, end);
    draw(false);
  });
  window.addEventListener('resize', redraw);

  return {
    redraw,
    clear() {
      host.hidden = true;
      data = undefined;
      delete host.dataset.start;
      delete host.dataset.end;
    },
    display(next: FixedComparison, report: ComparisonReport) {
      const previous = cursor.valueAsNumber;
      const same = lastRecord === report.recording.rawSha256;
      lastRecord = report.recording.rawSha256;
      data = next;
      host.dataset.start = cursor.min = String(next.start);
      host.dataset.end = String(next.end);
      cursor.max = String(next.end - 1);
      cursor.valueAsNumber = same && previous >= next.start && previous < next.end
        ? previous : Math.floor((next.start + next.end) / 2);
      describe(next, report);
      reveal();
      host.hidden = false;
      redraw();
    },
  };
}
