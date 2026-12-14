/** @lit-ok-file: Authored demonstration schedules in seconds, Hz and gain.
 * Examples go through the same validator and worker as hand-edited recordings. */
import { CHANNELS } from '../core/generators/projection.ts';
import { example, EXAMPLES, experiment, parseExperiment, type Example } from '../lab/model.ts';
import { FS, preset, type Clip, type SourceId } from '../mixer/model.ts';
import { branch } from './project.ts';

export const gallery = {
  score: ['Compose', 'Alpha fades into theta', 'A one-minute score with a frequency ramp, one blink, a temporal muscle burst and an electrode pop.'],
  blink: ['Process', EXAMPLES.blink, 'Inspect IC 1 after a notch filter. Check residual noise against the cost to neural activity.'],
  motion: ['Compare', EXAMPLES.motion, 'Compare a 90 µV limit with no rejection. Sweep the threshold to see what gets discarded.'],
  spindle: ['Inspect', 'Spindles in N2', 'Inspect the sigma band in a two-minute N2 recording with a manual spindle train.'],
  drift: ['Process', EXAMPLES.drift, 'Inspect how a high-pass changes the baseline and the underlying low-frequency EEG.'],
  control: ['Compare', EXAMPLES.control, 'Apply a filter to uncorrupted input to measure the distortion it introduces.'],
} as const;
export type Demo = keyof typeof gallery;
export function demo(id: Demo) {
  const title = gallery[id][1];
  const base = example('control');
  if (id === 'spindle') {
    const r = preset('n2', base.recipe.seed, 'linked-mastoid');
    r.timeline = { seconds: 120, clips: [], markers: [{ sample: 60 * FS, label: 'One minute' }] };
    r.strips.spindles.params.density = 6;
    return branch(title, parseExperiment(experiment(r)));
  }
  if (id !== 'score') {
    const row = branch(title, example(id as Example), id);
    if (id === 'control') row.b.filters.highpass = 1;
    return row;
  }
  const r = base.recipe;
  function clip(track: SourceId, start: number, end: number, from = 1, to = from, fade = 0): Clip {
    r.strips[track].mute = false;
    return { track, start: Math.round(start * FS), end: Math.round(end * FS), from, to, fade: Math.round(fade * FS) };
  }
  r.timeline = {
    seconds: 60,
    clips: [
      clip('alpha', 0, 20), { ...clip('alpha', 20, 25, 1, 0), hzFrom: 10, hzTo: 8 },
      clip('theta', 25, 40, 0.3, 1.4, 1),
      clip('blink', 32, 32.35), clip('emg', 35, 38, 1, 1, 0.1),
      clip('connectivity', 40, 60, 0, 1, 0.5), clip('pop', 50, 51.5),
    ],
    markers: [{ sample: 20 * FS, label: 'Alpha fade' }, { sample: 32 * FS, label: 'Blink' },
      { sample: 40 * FS, label: 'Coupled sources' }, { sample: 50 * FS, label: 'F3 pop' }],
  };
  r.strips.theta.params.focus = 70;
  r.strips.pop.params.lead = CHANNELS.indexOf('F3');
  return branch(title, parseExperiment(base));
}

export const help = `
  <section>
    <h3>Make a recording</h3>
    <p>Choose an example or start in Compose. A branch holds a recording recipe and two processing pipelines.
    Duplicate a branch before trying a different source mix. Undo and Redo include recording and processing edits.</p>
    <p>Generate is a rolling preview. Fixed generates its own continuous recording. Compose from preview takes
    the state, seed and reference into a new Reference mix. Changing duration synthesizes a new complete recording.</p>
    <h3>Schedule and inspect</h3>
    <p>Expand Timeline in Compose. Add a clip to activate a track only during its clips.
    Move or resize it and edit its gain, fades or frequency. Marker labels are annotations.
    Inspect the resulting mix on the scalp and in the spectrum.</p>
    <h3>Test recovery</h3>
    <p>Process configures A. Compare configures B and scores both over identical retained samples.
    Check time and neural energy lost before judging the error. Changing the recording clears both sets of ICA exclusions.</p>
    <h3>Keep your work</h3>
    <p>Save project stores all branches and settings. Save before closing the page. In Export, choose Experiment ZIP
    to keep the active branch’s original samples, sources and reports. Open checks the ZIP and verifies
    the replay before replacing your project. To read original data without replay, extract the ZIP.
    Open also accepts a project, a source preset or a lab report.</p>
    <h3>Shortcuts</h3>
    <p><kbd>Alt + 1–7</kbd> Workspace · <kbd>Ctrl/⌘ + Z</kbd> Undo · <kbd>Ctrl/⌘ + Shift + Z</kbd> Redo
    · <kbd>Ctrl/⌘ + S</kbd> Save project · <kbd>?</kbd> Help</p>
  </section>`;
