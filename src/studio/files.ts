import { edf } from '../interchange/edf.ts';
import { eeglab } from '../interchange/eeglab.ts';
import { measure, recording, signalChunks } from '../interchange/measurements.ts';
import { pack, unpack, type Comparison } from '../interchange/package.ts';
import { createLab } from '../lab/engine.ts';
import { report } from '../lab/export.ts';
import { eventCsv } from '../mixer/artifacts/events.ts';
import { createMixer } from '../mixer/engine.ts';
import { active, type Project } from './project.ts';
import { openProject, saveProject } from './serialization.ts';

export { FILE_LIMIT, openProject, saveProject } from './serialization.ts';
export { signalsCsv } from '../interchange/measurements.ts';
export type Format = 'project' | 'signals' | 'events' | 'a' | 'b' | 'edf' | 'set' | 'package';
type ExportRequest = { kind: Format; project: Project; comparison?: Comparison | undefined };
export type Request = { kind: 'open'; text: string } | { kind: 'unpack'; bytes: ArrayBuffer } | ExportRequest;
export type Reply = { project: Project } | { blob: Blob } | { error: string };

export async function downloadBlob({ kind, project, comparison }: ExportRequest) {
  const row = active(project);
  const { recipe } = row.experiment;
  switch (kind) {
    case 'package': return new Blob([await pack(project, comparison)], { type: 'application/zip' });
    case 'edf': return new Blob([edf(recording(row))], { type: 'application/octet-stream' });
    case 'set': return new Blob([eeglab(recording(row))], { type: 'application/octet-stream' });
    case 'signals': return new Blob([...signalChunks(measure(row))], { type: 'text/csv' });
    case 'events': return new Blob([eventCsv(recipe, createMixer()(recipe, 'recording'))], { type: 'text/csv' });
    case 'project': return new Blob([saveProject(project)], { type: 'application/json' });
    case 'a':
    case 'b': {
      const e = kind === 'a' ? row.experiment : { ...row.experiment, settings: row.b };
      return new Blob([JSON.stringify(report(e, createLab()(e), 0), null, 2)], { type: 'application/json' });
    }
  }
}

export function serveProject(port: Pick<Worker, 'onmessage' | 'postMessage'>) {
  port.onmessage = async ({ data }: MessageEvent<Request>) => {
    try {
      const reply: Reply = data.kind === 'open' ? { project: openProject(data.text) }
        : data.kind === 'unpack' ? { project: await unpack(new Uint8Array(data.bytes)) }
        : { blob: await downloadBlob(data) };
      port.postMessage(reply);
    } catch (err) {
      port.postMessage({ error: err instanceof Error ? err.message : 'File operation failed.' } satisfies Reply);
    }
  };
}
