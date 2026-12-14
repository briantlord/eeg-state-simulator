import { REFERENCE_LABEL } from '../analysis/referencing.ts';
import { STATE_LABELS } from '../core/types/state.ts';
import { ARTIFACTS, FS, audible, durationOf, NAMES, samplesOf } from '../mixer/model.ts';
import { ARCHIVE_LIMIT } from '../interchange/archive.ts';
import type { Comparison } from '../interchange/package.ts';
import type { Settings } from '../lab/model.ts';
import { FILE_LIMIT, type Format, type Reply, type Request } from './files.ts';
import { active, type Project } from './project.ts';
import './exports.css';

function download(name: string, blob: Blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000); // @lit-ok browser download grace period
}
function describe(s: Settings) {
  const { highpass, lowpass, notch } = s.filters;
  const stages = [highpass && 'HP ' + highpass + ' Hz', lowpass && 'LP ' + lowpass + ' Hz',
    notch && 'Notch ' + notch + ' Hz',
    s.ica && (s.excluded.length ? 'Exclude IC ' + s.excluded.map(i => i + 1).join(', ') : 'ICA fit only'),
    s.threshold && `±${s.threshold} µV · ${s.padMs} ms padding`];
  return stages.filter(Boolean).join(' · ') || 'Unprocessed';
}

export function mountFiles(host: HTMLElement, snapshot: () => Project, replace: (project: Project) => void,
  status: (text: string, error?: boolean) => void, comparison: () => Comparison | undefined, settled: () => boolean) {
  const actions: [Format | 'comparison', string, string][] = [
    ['package', 'Experiment ZIP', 'Reopen this package to verify the recording. Includes all project settings plus the active branch’s signals, separate sources, artifacts, reports and any completed comparison.'],
    ['edf', 'EDF+', 'Continuous 16-bit mixed EEG with annotations. Open in an EDF viewer or MNE. Each lead has its own voltage scale.'],
    ['set', 'EEGLAB SET', 'Continuous double-precision mixed EEG in µV with channel labels and events. Open in EEGLAB or MNE.'],
    ['project', 'Project JSON', 'All branches, source settings, timeline, processing A and B and excluded ICA maps. Reopen with this simulator.'],
    ['signals', 'Signals CSV', 'All 19 leads in µV. Includes neural, underlying and mixed EEG, both processed outputs and rejection masks. Gaps stay blank.'],
    ['events', 'Events CSV', 'Active artifact intervals, automation and user markers before referencing. End samples are exclusive.'],
    ['a', 'Pipeline A JSON', 'Settings, all-lead recovery scores and ICA diagnostics for A. Scores use A’s own retained times.'],
    ['b', 'Pipeline B JSON', 'The same report for B using B’s own retained times. Open either report in Process.'],
    ['comparison', 'Comparison JSON', 'Paired metrics on common samples and completed benchmark rows. Run Compare for this branch to enable.'],
  ];
  host.innerHTML = `
    <h2 id="out-name"></h2><p id="out-record"></p>
    <dl><dt>Artifacts</dt><dd id="out-additions"></dd><dt>Target</dt><dd id="out-target"></dd>
      <dt>Pipeline A</dt><dd id="out-a"></dd><dt>Pipeline B</dt><dd id="out-b"></dd></dl>
    <div class="out-list"></div>
    <p>EDF+ and SET contain the mix before processing. Choose the ZIP to preserve the original samples and both pipelines.
    Export each branch separately to keep its signals. Save project alone stores settings for regeneration.</p>`;
  const get = (id: string) => document.getElementById(id)!;
  const open = get('studio-open') as HTMLButtonElement;
  const save = get('studio-save') as HTMLButtonElement;
  const file = get('studio-file') as HTMLInputElement;
  const controls = new Map<string, HTMLButtonElement>();
  let worker: Worker | undefined;
  let generation = 0;

  function refresh() {
    const row = active(snapshot());
    const { recipe, settings } = row.experiment;
    get('out-name').textContent = row.name;
    get('out-record').textContent = [STATE_LABELS[recipe.state], REFERENCE_LABEL[recipe.reference],
      durationOf(recipe) + ' s', FS + ' Hz', samplesOf(recipe) + ' samples per lead',
      'Seed ' + recipe.seed, 'Artifact seed ' + recipe.artifactSeed].join(' · ');
    get('out-target').textContent = settings.target === 'neural' ? 'Neural signals only' : 'Before added artifacts';
    get('out-additions').textContent = ARTIFACTS.filter(id => audible(recipe, id)).map(id => NAMES[id]).join(', ') || 'None';
    get('out-a').textContent = describe(settings);
    get('out-b').textContent = describe(row.b);
    controls.get('comparison')!.disabled = !!worker || !comparison();
  }
  function busy(value: boolean) {
    save.disabled = open.disabled = value;
    for (const control of controls.values()) control.disabled = value;
    get('studio-stop').hidden = !value;
    if (!value && !host.hidden) refresh();
  }
  function stop() {
    generation++;
    worker?.terminate();
    worker = undefined;
    busy(false);
  }
  function perform(request: Request, title: string) {
    if (worker) return;
    const before = snapshot();
    try {
      const current = new Worker(new URL('../ui/signal-worker.ts', import.meta.url), { name: 'project', type: 'module' });
      worker = current;
      busy(true);
      status(request.kind === 'unpack' ? 'Verifying files and replaying the recording…' :
        request.kind === 'open' ? 'Checking project…' : 'Preparing download…');
      current.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (worker !== current) return;
        stop();
        if ('error' in data) return status(data.error, true);
        if ('project' in data) {
          if (JSON.stringify(before) !== JSON.stringify(snapshot())) return status('Project changed during import. Reopen the file.', true);
          replace(data.project);
          status(request.kind === 'unpack' ? 'Recording verified. Project opened.' : 'Project opened.');
        } else {
          download(title, data.blob);
          status('Download prepared.');
        }
      };
      current.onerror = current.onmessageerror = () => {
        if (worker !== current) return;
        stop();
        status('File worker failed. Your project is unchanged.', true);
      };
      current.postMessage(request, request.kind === 'unpack' ? [request.bytes] : []);
    } catch {
      stop();
      status('The file worker could not start.', true);
    }
  }
  function exportFile(kind: Format | 'comparison') {
    if (!settled()) return status('Wait for processing to finish before saving.', true);
    const project = snapshot();
    const row = active(project);
    const suffix = kind === 'package' ? '.zip' : kind === 'set' || kind === 'edf' ? '.' + kind
      : kind === 'signals' || kind === 'events' ? '.csv' : '.json';
    const title = (row.name.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 64) || 'EEG') + // @lit-ok filename bound
      '-' + row.experiment.recipe.seed + '-' + kind + suffix;
    if (kind === 'comparison') {
      const record = comparison();
      if (record) download(title, new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
      return;
    }
    perform({ kind, project, comparison: kind === 'package' ? comparison() : undefined }, title);
  }
  for (const [key, label, detail] of actions) {
    const action = document.createElement('button');
    const title = document.createElement('strong');
    const description = document.createElement('span');
    action.id = 'out-save-' + key;
    title.textContent = label + ' ↓';
    description.textContent = detail;
    action.append(title, description);
    action.onclick = () => exportFile(key);
    host.querySelector('.out-list')!.append(action);
    controls.set(key, action);
  }
  get('studio-stop').onclick = () => { stop(); status('File operation canceled.'); };
  save.onclick = () => exportFile('project');
  open.onclick = () => file.click();
  file.onchange = async () => {
    const choice = file.files?.[0];
    file.value = '';
    if (!choice || worker) return;
    const zip = /\.zip$/i.test(choice.name);
    if (choice.size > (zip ? ARCHIVE_LIMIT : FILE_LIMIT)) {
      return status(zip ? 'Choose a simulator package under 192 MiB.' : 'Choose a project or report under 4 MiB.', true);
    }
    const ticket = ++generation;
    const before = JSON.stringify(snapshot());
    try {
      const request: Request = zip ? { kind: 'unpack', bytes: await choice.arrayBuffer() }
        : { kind: 'open', text: await choice.text() };
      if (generation !== ticket) return;
      if (before !== JSON.stringify(snapshot())) return status('Project changed during import. Reopen the file.', true);
      perform(request, '');
    } catch { status('Could not read the selected file.', true); }
  };
  return { refresh };
}
