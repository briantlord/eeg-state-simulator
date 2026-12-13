/**
 * Local dataset orchestration. Signal generation stays in the existing exporter.
 * @lit-ok-file: filesystem layout, byte/time conversions, uint32 seed bounds and operational
 * resource-admission limits/estimates. These constants do not set physiological parameters.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync,
  renameSync, rmSync, statfsSync, writeFileSync,
} from 'node:fs';
import { availableParallelism, freemem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STATE_IDS, isStateId, type StateId } from '../core/types/state.ts';
import { scalarValue } from '../core/registry.ts';
import { ALL_CHANNELS } from '../core/generators/projection.ts';
import { RELEASE_CALIBRATION, RELEASE_PROFILE_ID, releasedOptions } from '../core/release.ts';
import { ISOLATED_MECHANISMS } from '../core/profile.ts';
import { assertSeed } from '../core/validation.ts';
import type { SleepModel } from '../core/spectrum.ts';
import {
  checkParticipantSeed, isFittedSpectralModel, makeRunManifest, publishStagedDirectory, validateEpochDirectory,
} from './epoch_dir.ts';
import { modelFingerprint, fileDigest } from './provenance.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GIB = 1024 ** 3;
export interface BatchConfig {
  records: number;
  epochs: number;
  seed: number;
  states: StateId[];
  profile: 'released' | 'isolated';
  spectralModel?: SleepModel;
  /** Fixed for this entire dataset. Each record still has a distinct realization seed. */
  participantSeed?: number;
}
export interface BatchLimits {
  workers: number;
  maxGiB: number;
  minFreeGiB: number;
}
export interface BatchJob { id: string; index: number; seed: number; state: StateId }
interface FileEntry { path: string; bytes: number; sha256: string }
interface Receipt { schemaVersion: 1; recipeId: string; job: BatchJob; bytes: number; files: FileEntry[] }
interface Dataset { schemaVersion: 1; recipeId: string; config: BatchConfig; identity: ReturnType<typeof identity> }

const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
const digest = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const positiveInt = (n: number): boolean => Number.isSafeInteger(n) && n > 0;
export function validateConfig(c: BatchConfig): void {
  if (!positiveInt(c.records)) throw new Error('records must be a positive safe integer');
  if (!positiveInt(c.epochs) || c.epochs > 20) throw new Error('epochs must be between 1 and 20 (at most 600 seconds per record)');
  assertSeed(c.seed);
  assertSeed(c.seed + c.records - 1);
  if (!c.states.length || !c.states.every(isStateId) || new Set(c.states).size !== c.states.length) throw new Error('states must be a nonempty list of distinct registered states');
  if (!['released', 'isolated'].includes(c.profile)) throw new Error('profile must be released or isolated');
  if (c.spectralModel !== undefined && !isFittedSpectralModel(c.spectralModel)) throw new Error('Invalid spectral model');
  checkParticipantSeed(c.participantSeed, c.spectralModel);
}
export function jobAt(c: BatchConfig, index: number): BatchJob {
  if (!Number.isSafeInteger(index) || index < 0 || index >= c.records) throw new Error('Record index out of range');
  return { id: `record_${String(index).padStart(10, '0')}`, index, seed: c.seed + index, state: c.states[index % c.states.length]! };
}
export function planBatch(c: BatchConfig, limits: BatchLimits) {
  validateConfig(c);
  if (!positiveInt(limits.workers) || limits.workers > 32) throw new Error('workers must be between 1 and 32');
  if (!Number.isFinite(limits.maxGiB) || limits.maxGiB <= 0 || !Number.isFinite(limits.minFreeGiB) || limits.minFreeGiB < 0) throw new Error('Storage limits must be finite; maxGiB > 0 and minFreeGiB >= 0');
  const rawRecordBytes = c.epochs * scalarValue('epoch_display') * scalarValue('fs') * ALL_CHANNELS.length * 8;
  // Conservative admission reservations, not a filesystem quota or a measured RSS bound.
  const reservedRecordBytes = rawRecordBytes * 2 + 8 * 1024 ** 2;
  const estimatedWorkerBytes = rawRecordBytes * 24 + 256 * 1024 ** 2;
  if (!Number.isSafeInteger(reservedRecordBytes * c.records)) throw new Error('Dataset estimate exceeds safe integer range');
  return {
    records: c.records, epochsPerRecord: c.epochs,
    ...(c.spectralModel ? { spectralModel: c.spectralModel } : {}),
    ...(c.participantSeed !== undefined ? { participantSeed: c.participantSeed } : {}),
    signalHours: c.records * c.epochs * scalarValue('epoch_display') / 3600,
    rawSignalGiB: rawRecordBytes * c.records / GIB,
    reservedGiB: reservedRecordBytes * c.records / GIB,
    reservedRecordBytes, estimatedWorkerGiB: estimatedWorkerBytes / GIB,
    workers: Math.min(limits.workers, c.records), availableCPUs: availableParallelism(),
    fitsBudget: reservedRecordBytes * c.records <= limits.maxGiB * GIB,
    states: c.states, firstSeed: c.seed, lastSeed: c.seed + c.records - 1,
  };
}

function identity() {
  return {
    model: modelFingerprint(), calibration: fileDigest('prep/fixtures/snr_calibration.json'),
    exporter: digest(['bin/eegsim-export.mts', 'bin/eegsim-batch.mts', 'src/io/epoch_dir.ts', 'src/io/provenance.ts', 'src/io/batch.ts']
      .map(path => path + '\0' + readFileSync(join(ROOT, path), 'utf8').replaceAll('\r\n', '\n')).join('\0')),
    node: process.version, platform: process.platform, arch: process.arch,
  };
}
function dataset(c: BatchConfig): Dataset {
  const id = identity();
  if (JSON.stringify(id.model) !== JSON.stringify(RELEASE_CALIBRATION.fingerprint)) throw new Error('Calibration is stale; run npm run calibrate');
  return { schemaVersion: 1, recipeId: digest(JSON.stringify({ config: c, identity: id })), config: c, identity: id };
}
function assertDirectory(path: string): void {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Dataset directories must be ordinary directories, not links');
}
function inventory(dir: string, prefix = '', skipReceipt = true): FileEntry[] {
  assertDirectory(dir);
  const entries: FileEntry[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (skipReceipt && !prefix && name === 'complete.json') continue;
    const path = join(dir, name), rel = prefix + name, stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error('Dataset contains a symbolic link');
    if (stat.isDirectory()) entries.push(...inventory(path, rel + '/'));
    else if (stat.isFile()) entries.push({ path: rel, bytes: stat.size, sha256: digest(readFileSync(path)) });
    else throw new Error('Dataset contains a non-regular file');
  }
  return entries;
}
function validateRecord(dir: string, data: Dataset, job: BatchJob, completed = false): void {
  const isolated = data.config.profile === 'isolated';
  validateEpochDirectory(dir, makeRunManifest({
    seed: job.seed, state: job.state, csv: false, nEpochs: data.config.epochs,
    configuration: {
      profile: isolated ? 'isolated-fixture' : RELEASE_PROFILE_ID,
      options: {
        ...releasedOptions(isolated ? ISOLATED_MECHANISMS : {}),
        ...(data.config.spectralModel ? { spectralModel: data.config.spectralModel } : {}),
        ...(data.config.participantSeed !== undefined ? { participantSeed: data.config.participantSeed } : {}),
      },
    },
    provenance: { ...data.identity.model, calibrationSha256: data.identity.calibration },
  }), completed);
}
function verifyRecord(dir: string, data: Dataset, job: BatchJob): Receipt {
  if (!lstatSync(join(dir, 'complete.json')).isFile() || lstatSync(join(dir, 'complete.json')).isSymbolicLink()) throw new Error('Completion receipt must be an ordinary file');
  const receipt: Receipt = JSON.parse(readFileSync(join(dir, 'complete.json'), 'utf8'));
  if (receipt.schemaVersion !== 1 || receipt.recipeId !== data.recipeId || JSON.stringify(receipt.job) !== JSON.stringify(job)) throw new Error(`Completion receipt mismatch: ${job.id}`);
  const files = inventory(dir);
  if (JSON.stringify(files) !== JSON.stringify(receipt.files) || files.reduce((sum, f) => sum + f.bytes, 0) !== receipt.bytes) throw new Error(`Checksum mismatch: ${job.id}; retain this record for inspection and use a new output directory`);
  validateRecord(dir, data, job, true);
  return receipt;
}
function writeExclusive(path: string, value: unknown): void { writeFileSync(path, json(value), { flag: 'wx' }); }
function atomicJson(path: string, value: unknown): void {
  const temp = path + '.tmp-' + randomUUID();
  writeExclusive(temp, value);
  renameSync(temp, path);
}
function regularChildPath(out: string, name: string): string {
  const path = resolve(out, name);
  if (dirname(path) !== out) throw new Error('Invalid child path');
  return path;
}

/** Verify and resume accept the same on-disk layout, including retained interrupted workers. */
function inspectDataset(out: string, records: number) {
  let partialBytes = 0, partialDirectories = 0;
  const present = new Set<number>();
  for (const entry of readdirSync(out, { withFileTypes: true })) {
    const name = entry.name;
    if (['dataset.json', 'progress.json', '.batch.lock'].includes(name) && entry.isFile()) continue;
    const record = /^record_(\d{10})$/.exec(name);
    const partial = /^\.partial-record_(\d{10})-[A-Za-z0-9-]+$/.exec(name);
    if (!entry.isDirectory() || (!record && !partial)) throw new Error('Unexpected file in dataset directory');
    const index = Number((record ?? partial)![1]);
    if (index >= records) throw new Error('Unexpected record in dataset directory');
    if (record) present.add(index);
    else {
      partialDirectories++;
      partialBytes += inventory(regularChildPath(out, name), '', false).reduce((sum, file) => sum + file.bytes, 0);
    }
  }
  return { present, partialBytes, partialDirectories };
}
/** The caller must explicitly remove a stale .batch.lock after confirming no batch is running. */
export async function runBatch(outArg: string, c: BatchConfig, limits: BatchLimits, mode: 'new' | 'resume' | 'verify' = 'new') {
  const plan = planBatch(c, limits), out = resolve(outArg);
  if (mode !== 'verify' && !plan.fitsBudget) throw new Error(`Plan reserves ${plan.reservedGiB.toFixed(2)} GiB; increase --max-gib or reduce the record count`);
  const data = dataset(c);
  if (mode === 'new') {
    mkdirSync(dirname(out), { recursive: true });
    mkdirSync(out); // Never adopt or overwrite an existing destination implicitly.
  }
  assertDirectory(out);
  const lock = join(out, '.batch.lock');
  const fd = openSync(lock, 'wx');
  writeFileSync(fd, json({ pid: process.pid, started: new Date().toISOString() }));
  closeSync(fd);
  const children = new Set<ChildProcess>();
  let interrupted = false, failure: Error | undefined;
  const stop = (): void => { interrupted = true; for (const child of children) child.kill(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  const started = Date.now();
  let completed = 0, generated = 0, bytes = 0, next = 0;
  let partialBytes = 0, partialDirectories = 0;
  const summary = () => ({ schemaVersion: 1, recipeId: data.recipeId, completed, records: c.records, bytes, partialBytes,
    partialDirectories, generatedThisRun: generated, elapsedSeconds: (Date.now() - started) / 1000 });
  try {
    if (mode === 'new') writeExclusive(join(out, 'dataset.json'), data);
    const layout = inspectDataset(out, c.records);
    ({ partialBytes, partialDirectories } = layout);
    if (mode !== 'new') {
      const saved = JSON.parse(readFileSync(join(out, 'dataset.json'), 'utf8'));
      if (JSON.stringify(saved) !== JSON.stringify(data)) throw new Error('Resume refused: recipe, exporter, model, runtime or platform changed; use a new output directory');
    }
    const done = layout.present;
    for (let i = 0; i < c.records; i++) {
      await new Promise<void>(resume => setImmediate(resume));
      if (interrupted) throw new Error('Batch interrupted');
      const job = jobAt(c, i), dir = regularChildPath(out, job.id);
      if (done.has(i)) {
        assertDirectory(dir);
        const receipt = verifyRecord(dir, data, job);
        bytes += receipt.bytes + lstatSync(join(dir, 'complete.json')).size; completed++;
      } else if (mode === 'verify') throw new Error(`Dataset incomplete: ${job.id}`);
    }
    if (mode === 'verify') { console.log(JSON.stringify(summary())); return summary(); }
    const activeWorkers = plan.workers;
    if (completed < c.records && freemem() < (plan.estimatedWorkerGiB * activeWorkers + 0.5) * GIB) throw new Error('Insufficient free RAM for the requested concurrency; reduce --workers or --epochs');
    let reserved = 0;
    const worker = async (): Promise<void> => {
      while (!interrupted && !failure) {
        let index = next++;
        while (index < c.records && done.has(index)) index = next++;
        if (index >= c.records) return;
        const job = jobAt(c, index);
        const reservation = plan.reservedRecordBytes;
        if (bytes + partialBytes + reserved + reservation > limits.maxGiB * GIB) throw new Error('Storage budget exhausted; completed records are preserved');
        const disk = statfsSync(out);
        if (disk.bavail * disk.bsize < limits.minFreeGiB * GIB + reserved + reservation) throw new Error('Free disk reserve reached; completed records are preserved');
        reserved += reservation;
        const stage = regularChildPath(out, `.partial-${job.id}-${randomUUID()}`);
        await new Promise<void>((resolveChild, rejectChild) => {
          const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', join(ROOT, 'bin/eegsim-export.mts'),
            '--seed', String(job.seed), '--state', job.state, '--epochs', String(c.epochs), '--profile', c.profile,
            ...(c.spectralModel ? ['--spectral-model', c.spectralModel] : []),
            ...(c.participantSeed !== undefined ? ['--participant-seed', String(c.participantSeed)] : []),
            '--csv', 'false', '--out', stage],
          { cwd: ROOT, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
          children.add(child);
          // Error contents can contain local paths. Keep them out of dataset metadata/logs.
          child.stderr?.resume();
          child.once('error', () => { children.delete(child); rejectChild(new Error(`Could not launch exporter for ${job.id}`)); });
          child.once('close', code => { children.delete(child); code === 0 ? resolveChild() : rejectChild(new Error(`Exporter failed for ${job.id} (exit ${code}); partial output retained`)); });
        });
        if (interrupted) throw new Error('Batch interrupted; partial output retained');
        // A long run must not silently mix revisions if code changes while it is working.
        if (JSON.stringify(identity()) !== JSON.stringify(data.identity)) throw new Error('Source or runtime changed during generation; partial output retained');
        validateRecord(stage, data, job);
        const files = inventory(stage), recordBytes = files.reduce((sum, file) => sum + file.bytes, 0);
        const receipt: Receipt = { schemaVersion: 1, recipeId: data.recipeId, job, bytes: recordBytes, files };
        writeExclusive(join(stage, 'complete.json'), receipt);
        const actualBytes = recordBytes + lstatSync(join(stage, 'complete.json')).size;
        if (actualBytes > reservation) throw new Error('Record exceeded its conservative size reservation; partial output retained, increase budget and inspect');
        publishStagedDirectory(stage, regularChildPath(out, job.id));
        reserved -= reservation; bytes += actualBytes; completed++; generated++;
        atomicJson(join(out, 'progress.json'), summary());
        console.log(`completed ${completed}/${c.records} | ${job.id} ${job.state} seed=${job.seed} | ${(bytes / GIB).toFixed(3)} GiB`);
      }
    };
    await Promise.all(Array.from({ length: activeWorkers }, async () => {
      try { await worker(); } catch (error) { failure ??= error instanceof Error ? error : new Error('Batch failed'); stop(); }
    }));
    atomicJson(join(out, 'progress.json'), summary());
    if (failure) throw failure;
    if (interrupted) throw new Error('Batch interrupted; resume with the same recipe');
    console.log(JSON.stringify(summary()));
    return summary();
  } finally {
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
    // Only our own ordinary lock file is removed. Records and partials are never deleted.
    rmSync(lock);
  }
}

export function defaultStates(): StateId[] { return [...STATE_IDS]; }
