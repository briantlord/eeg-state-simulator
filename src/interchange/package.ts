import pkg from '../../package.json' with { type: 'json' };
import type { Plan, Row } from '../compare/types.ts';
import type { Benchmark } from '../compare/report.ts';
import { CHANNELS } from '../core/generators/projection.ts';
import { GENERATOR_VERSION } from '../core/registry.ts';
import { report } from '../lab/export.ts';
import { eventCsv } from '../mixer/artifacts/events.ts';
import { FS, TRACKS, audible, samplesOf } from '../mixer/model.ts';
import { active, same, type Project } from '../studio/project.ts';
import { compatiblePackage, REPLAY_VERSION } from '../studio/compat.ts';
import { FILE_LIMIT, openProject, saveProject } from '../studio/serialization.ts';
import { makeZip, readZip, sha256, type Entries } from './archive.ts';
import { edf } from './edf.ts';
import { eeglab } from './eeglab.ts';
import { doubles, measure, recording, signalChunks } from './measurements.ts';

export interface Comparison { plan: Plan; row: Row; benchmark?: Benchmark }

const guide = `EEG Simulator · synthetic experiment
Open the original ZIP in the simulator to check and regenerate the editable project.
To inspect the archived values in other software, extract the ZIP first.

project.json contains every branch, both pipelines and any excluded ICA maps.
All recordings and results here are for the ACTIVE branch only, selected by the
zero-based active index. Export once per branch to archive other recordings.
manifest.json identifies the version, sample rate, channel order, reference,
active tracks and SHA-256 hashes of the uncompressed files. Hashes check
integrity. They cannot establish who created a file.

signals.csv uses microvolts, zero-based samples and seconds. Neural excludes
the Recording track. Underlying adds that track when active. Mix includes
the active artifacts. A and B have blanks at rejected times. Rejection flags
are 1 at gaps. No samples are removed from the time axis.
sources/<track>.f64 contains each audible contribution after gain, time edits
and reference. Their sum reconstructs Mix up to floating-point roundoff.
outputs/a.f64 and outputs/b.f64 contain the processed arrays BEFORE rejection.
Every .f64 file is a channel-major matrix of little-endian float64 microvolts,
shape (len(channels), samples) in manifest order. For example in NumPy
  x = np.fromfile('outputs/a.f64', dtype='<f8').reshape(19, -1)

events.json preserves labels and sample times. End samples are exclusive.
Markers and ECG R peaks occupy one sample. Spindle onsets are points.
events.csv describes pre-reference insertions, clips, gains and markers with
spreadsheet escaping. Event times describe the generator, even when a
reference cancels a voltage. No sensor-level event detection was used.
report-a.json and report-b.json give recovery scores for each pipeline on
its own retained times. If present, comparison.json stores the last matching
paired result and any completed sweep. Reopening does not resume a sweep.

recording.edf is EDF+C with 16-bit rounding and a synthetic date.
recording.set is a self-contained EEGLAB MAT file with double precision.
Both contain the full mixed EEG BEFORE either pipeline. In Python with MNE
  import mne
  raw = mne.io.read_raw_eeglab('recording.set', preload=True)
  mix_uv = raw.get_data(units='uV')
  edf = mne.io.read_raw_edf('recording.edf', infer_types=True, preload=True)
EDF lead labels include the derivation suffix. In MATLAB with EEGLAB
  EEG = pop_loadset('filename','recording.set','filepath',pwd);
EEGLAB event latencies count samples from one. The CSV and JSON count from zero.
SET text uses reversible Unicode escapes for characters outside the Basic
Multilingual Plane. Some EDF readers interpret @@ followed by a lead name as
a channel tag. Use events.json for the original marker text.
`;

const encode = (text: string) => new TextEncoder().encode(text);
const json = (data: unknown) => encode(JSON.stringify(data, null, 2));
const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
const schema = 'eeg-package-v1';

function metadata(project: Project, app = pkg.version) {
  const row = active(project);
  const { recipe } = row.experiment;
  return { schema, app, replayVersion: REPLAY_VERSION, generator: GENERATOR_VERSION,
    active: project.active, name: row.name, fsHz: FS, samples: samplesOf(recipe), channels: CHANNELS,
    unit: 'uV', reference: recipe.reference, sourceTracks: TRACKS.filter(track => audible(recipe, track)) };
}

// Produce one snapshot. Avoid retaining a second copy of the entire archive
// while replaying it. No signal arrays enter the editable history.
function* payload(project: Project, app = pkg.version): Generator<[string, Uint8Array<ArrayBuffer>]> {
  const row = active(project);
  const { experiment, b } = row;
  const { recipe } = experiment;
  const result = measure(row);
  const input = recording(row, result.render);
  yield ['recording.edf', edf(input)];
  yield ['recording.set', eeglab(input)];
  yield ['events.json', json({ fsHz: FS, events: input.events })];
  yield ['events.csv', encode(eventCsv(recipe, result.render(recipe, 'recording')))];
  // Rebuild every measurement. Only the exporting patch label comes from the
  // verified archive so that both reports can still be compared byte for byte.
  yield ['report-a.json', json({ ...report(experiment, result.a, 0), app })];
  yield ['report-b.json', json({ ...report({ ...experiment, settings: b }, result.b, 0), app })];
  yield ['outputs/a.f64', doubles(result.a.processed)];
  yield ['outputs/b.f64', doubles(result.b.processed)];
  for (const track of metadata(project).sourceTracks) {
    yield ['sources/' + track + '.f64', doubles(result.render(recipe, track).source)];
  }
  const chunks = Array.from(signalChunks(result), encode);
  const csv = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { csv.set(chunk, offset); offset += chunk.length; }
  yield ['signals.csv', csv];
}

export async function pack(project: Project, comparison?: Comparison) {
  const row = active(project);
  const entries: Entries = new Map([['README.txt', encode(guide)], ['project.json', encode(saveProject(project))]]);
  if (comparison) {
    const { plan } = comparison;
    if (!same(row.experiment.recipe, plan.recipe) || !same(row.experiment.settings, plan.a) || !same(row.b, plan.b)) {
      throw new Error('The comparison belongs to a different recording or pipeline.');
    }
    entries.set('comparison.json', json(comparison));
  }
  for (const [path, bytes] of payload(project)) entries.set(path, bytes);
  const files = [];
  for (const [path, data] of entries) files.push({ path, bytes: data.length, sha256: await sha256(data) });
  entries.set('manifest.json', json({ ...metadata(project), files }));
  return makeZip(entries);
}

/** The original files remain independently readable in a ZIP utility, even
 * when a later runtime cannot exactly reproduce them. Never substitute a
 * different recording or trust imported scores in the editor. */
export async function unpack(bytes: Uint8Array<ArrayBuffer>): Promise<Project> {
  const entries = readZip(bytes);
  const invalid = () => new Error('Incomplete or inconsistent experiment package. Use the original ZIP.');
  const manifest = entries.get('manifest.json');
  const settings = entries.get('project.json');
  if (!manifest || manifest.length > FILE_LIMIT || !settings || settings.length > FILE_LIMIT ||
      !entries.has('README.txt')) throw invalid();
  const { files, ...details } = JSON.parse(decode(manifest));
  entries.delete('manifest.json');
  if (details.schema !== schema || !Array.isArray(files) || entries.size !== files.length) throw invalid();
  const checked = new Set<string>();
  for (const file of files) {
    const data = entries.get(file?.path);
    if (!data || checked.has(file.path) || file.bytes !== data.length || file.sha256 !== await sha256(data)) {
      throw invalid();
    }
    checked.add(file.path);
  }
  if (!compatiblePackage(details.app, details.replayVersion) || details.generator !== GENERATOR_VERSION) {
    throw new Error('Reopen in the original version or extract the ZIP to use the archived samples and results.');
  }
  const projectText = decode(settings);
  const header = JSON.parse(projectText);
  if (header?.app !== details.app || header.replayVersion !== details.replayVersion) throw invalid();
  const project = openProject(projectText);
  if (!same(details, metadata(project, details.app))) throw invalid();
  for (const key of ['README.txt', 'project.json', 'comparison.json']) checked.delete(key);
  for (const [path, regenerated] of payload(project, details.app)) {
    if (!checked.delete(path)) throw invalid();
    const stored = entries.get(path)!;
    if (regenerated.length !== stored.length || !regenerated.every((v, i) => v === stored[i])) {
      throw new Error('Replay differs in ' + path + '. Extract the ZIP for original data or use the original browser.');
    }
  }
  if (checked.size) throw invalid();
  return project;
}
