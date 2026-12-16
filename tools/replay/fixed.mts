/**
 * Read only the files named on the command line. File checks validate archived
 * bytes against the report. Explicit regeneration additionally tests the model.
 */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual as same, parseArgs } from 'node:util';
import { compareFixed } from '../../src/analysis/fixed-comparison.ts';
import { applyReference } from '../../src/analysis/referencing.ts';
import { fitPhaseHarmonic } from '../../src/core/dsp/phaseHarmonic.ts';
import { composeState } from '../../src/core/generators/compose.ts';
import { ALL_CHANNELS } from '../../src/core/generators/projection.ts';
import { RELEASE_CALIBRATION, releasedOptions } from '../../src/core/release.ts';
import { modelFingerprint } from '../../src/io/provenance.ts';
import { replayIdentity, sameReport, validateReport } from '../../src/ui/fixed-validation.ts';
import { comparisonReport, type ComparisonReport, csvHeader, recordingIdentity } from '../../src/ui/fixed-export.ts';

const usage = 'node --experimental-strip-types --no-warnings tools/replay/fixed.mts REPORT.json [SAMPLES.csv] [RAW.f64] [--regenerate]';
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');

function check(ok: boolean, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

function boundedRead(path: string, limit: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const info = fstatSync(fd);
    check(info.isFile() && info.size > 0 && info.size <= limit, 'Invalid file type or size');
    const data = Buffer.alloc(info.size);
    let read = 0;
    while (read < data.length) {
      const count = readSync(fd, data, read, data.length - read, null);
      check(count > 0, 'Truncated input');
      read += count;
    }
    check(fstatSync(fd).size === data.length, 'Input changed while reading');
    return data;
  } finally { closeSync(fd); }
}

/** Parse the exact export format. Hash numeric bytes rather than rounded display values. */
function verifyCsv(path: string, r: ComparisonReport) {
  const { start, sampleCount } = r.interval;
  const lines = boundedRead(path, 128 + sampleCount * 180).toString('utf8').split('\n', sampleCount + 3);
  check(lines[0] === csvHeader &&
    lines.length === sampleCount + 2 && lines.at(-1) === '', 'CSV header or length mismatch');
  const hashes = [r.rawSha256, r.a.sha256, r.b.sha256, r.beltSha256, r.phaseSha256];
  const columns = hashes.map(() => new Float64Array(sampleCount));
  for (let i = 0; i < sampleCount; i++) {
    const row = lines[i + 1]!.split(',', 8);
    const sample = start + i;
    check(row.length === 7 && row[0] === String(sample) && row[1] === String(sample / r.recording.fs),
      'CSV sample or time mismatch');
    columns.forEach((column, index) => {
      const token = row[index + 2]!;
      const value = Number(token);
      check(Number.isFinite(value) && (token === String(value) || token === '-0'), 'Invalid CSV value');
      column[i] = value;
    });
  }
  const bytes = Buffer.alloc(sampleCount * 8);
  columns.forEach((column, index) => {
    for (let i = 0; i < sampleCount; i++) bytes.writeDoubleLE(column[i]!, i * 8);
    check(sha(bytes) === hashes[index], 'CSV column digest mismatch');
  });
  for (const [i, arm] of [r.a, r.b].entries()) {
    const fit = fitPhaseHarmonic(columns[i + 1]!, columns[4]!);
    check(!!fit && Math.abs(fit.amplitude - arm.recoveredUv) <= 1e-10 * Math.max(1, arm.recoveredUv),
      'Recovered amplitude does not match CSV');
  }
}

/** Rebuild the unfiltered derivation from the named channel-major raw layout. */
function verifyRaw(path: string, r: ComparisonReport) {
  const { sampleCount, rawSha256 } = r.recording;
  const size = sampleCount * ALL_CHANNELS.length * 8;
  const raw = boundedRead(path, size);
  check(raw.length === size && sha(raw) === rawSha256, 'Raw recording digest mismatch');
  const channels = ALL_CHANNELS.map((_, ch) => {
    const lead = new Float64Array(r.interval.sampleCount);
    const offset = ch * sampleCount + r.interval.start;
    for (let i = 0; i < lead.length; i++) lead[i] = raw.readDoubleLE((offset + i) * 8);
    return lead;
  });
  const view = applyReference(channels, r.spec.reference);
  const crop = view.channels[view.labels.indexOf(r.spec.channel)]!;
  const bytes = Buffer.alloc(crop.length * 8);
  for (let i = 0; i < crop.length; i++) bytes.writeDoubleLE(crop[i]!, i * 8);
  check(sha(bytes) === r.rawSha256, 'Raw derivation does not match the selected interval');
}

export async function verifyFixed(args: string[]) {
  const { positionals: [report, ...files], values } = parseArgs({
    args, allowPositionals: true, options: { regenerate: { type: 'boolean' } },
  });
  check(!!report && files.length <= 2, usage);
  const r: ComparisonReport = JSON.parse(boundedRead(report, 1024 * 1024).toString('utf8'));
  validateReport(r);
  const checks = ['report structure and settings'];
  const { recipe, sampleCount, fs } = r.recording;
  if (files[0]?.toLowerCase().endsWith('.csv')) {
    verifyCsv(files.shift()!, r);
    checks.push('CSV samples and recovered amplitudes');
  }
  if (files.length) {
    check(files.length === 1 && files[0]!.toLowerCase().endsWith('.f64'), usage);
    verifyRaw(files[0]!, r);
    checks.push('raw recording bytes and derivation');
  }
  if (values.regenerate) {
    // validateReport checked the archived identity. Independently verify the
    // local implementation before attributing any new samples to this build.
    check(same(modelFingerprint(), RELEASE_CALIBRATION.fingerprint),
      'Local model inputs differ from the release calibration');
    const record = composeState(recipe.seed, recipe.state, sampleCount, fs, releasedOptions(recipe.compose));
    const id = replayIdentity(await recordingIdentity(record, recipe), r.recording.appVersion, r.recording.fingerprint);
    const replay = await comparisonReport(id, r.spec, compareFixed(record, r.spec));
    check(sameReport(replay, r),
      'Regeneration mismatch. Check the report, application version and JS runtime. Exact equality requires a matching build and engine.');
    checks.push('exact regeneration');
  }
  return checks;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log('Verified ' + (await verifyFixed(process.argv.slice(2))).join(', ') + '.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Verification failed');
    process.exitCode = 1;
  }
}
