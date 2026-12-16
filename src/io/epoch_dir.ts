/**
 * Seam 9 — export writes a DIRECTORY of fixed-schema epochs, not a single file.
 *
 * This is also the boundary the harness measures (DECISIONS D7): `/prep` invokes the headless
 * CLI and reads what lands here. Two consequences that shaped the format:
 *
 *  1. **The harness-facing signal is binary float64, not CSV.** Build Plan section 8 says CSV;
 *     harness section 8 requires float64. G2's bit-identity check run through a lossy
 *     serializer tests the serializer rather than the generator — the same argument harness
 *     section 8 uses to reject EDF. A CSV is written alongside for human inspection and is
 *     never read back by a gate.
 *  2. **The sidecar carries injected ground truth.** Every recovery gate needs it. Without it
 *     the harness would have to reimplement generator internals to reconstruct truth, and at
 *     Tier 2 that means the Python package and the harness must agree on the reconstruction —
 *     reintroducing the parity requirement the plan strikes.
 *
 * @lit-ok-file: the binary float64 epoch-directory format — 8 bytes per sample, the 0x3f
 * high-byte little-endian probe, CSV precision of 9 significant figures, a 5-digit zero-padded
 * epoch index. Serialization layout, no signal parameter.
 */
import {
  lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, toNamespacedPath } from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { EVENT_SCHEMA_VERSION, eventsInWindow, type EventList, type GeneratedEvent } from '../core/types/event.ts';
import type { StateId } from '../core/types/state.ts';
import type { ComposeResult } from '../core/generators/compose.ts';
import { N3_MODEL, validateSlowModel, type SlowWaveModel } from '../core/generators/slowWaveModel.ts';
import { validateRegionalTruth, type RegionalTruth } from '../core/generators/regionalModel.ts';
import { TRAVELING_MODEL, type TravelingRecipe } from '../core/generators/travelingModel.ts';
import { validateIndividualTruth, type IndividualTruth } from '../core/generators/individualModel.ts';
import { validateAdaptiveTruth, type AdaptiveTruth } from '../core/generators/adaptiveModel.ts';
import { isRegionalModel, type SleepModel } from '../core/spectrum.ts';
import { MAX_SEED, assertSignalDimensions } from '../core/validation.ts';
import { GENERATOR_VERSION, electrodeSet, scalarValue } from '../core/registry.ts';
import { ALL_CHANNELS } from '../core/generators/projection.ts';
import { RNG_IDENTITY } from '../core/rng/xoshiro128pp.ts';

// v2 added the full aperiodic mixture. v3 added respiratory aperiodic loading/phase and
// per-band periodic modulation. v4 adds respiratory event hazards and realized event-marker
// phases. v5 adds realized respiratory, cardiac and event-phase summaries. v6 adds the
// released cortical infra-slow source and modulation truth. Legacy primary fields stay so
// older analyses remain meaningful.
export const EPOCH_SCHEMA_VERSION = scalarValue('export_schema_version');

export function isFittedSpectralModel(value: unknown): value is SleepModel {
  return value === 'hmc-v3' || value === 'hmc-v4' || isRegionalModel(value);
}

export function checkParticipantSeed(seed: unknown, model: unknown): asserts seed is number | undefined {
  if (seed === undefined) return;
  if (!isRegionalModel(model)) throw new Error('--participant-seed requires --spectral-model regional-v5, traveling-v6, adaptive-v7 or individual-v8');
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED) {
    throw new Error('--participant-seed must be an unsigned 32-bit integer');
  }
}

/** Canonical options for both CLIs. Keep reference recipes identical when explicitly selected. */
export function spectralOption(value: string | undefined, participant?: string): {
  spectralModel?: SleepModel; participantSeed?: number;
} {
  if (value !== undefined && value !== 'reference' && !isFittedSpectralModel(value)) {
    throw new Error('Expected --spectral-model reference, hmc-v3, hmc-v4, regional-v5, traveling-v6, adaptive-v7 or individual-v8');
  }
  if (participant !== undefined && !/^\d+$/.test(participant)) {
    throw new Error('--participant-seed must be an unsigned 32-bit integer');
  }
  const seed = participant === undefined ? undefined : Number(participant);
  checkParticipantSeed(seed, value);
  if (value === undefined || value === 'reference') return {};
  return { spectralModel: value, ...(seed !== undefined ? { participantSeed: seed } : {}) };
}

export function spectralNotice(model: SleepModel | undefined, states: readonly StateId[]): string | undefined {
  if (model === 'hmc-v3' && states.includes('n3')) {
    return 'Experimental HMC v3 N3 underproduces high-amplitude slow waves. Use reference for slow-wave scoring.';
  }
  if (model === 'hmc-v4' && states.some(s => s !== 'wake_ec' && s !== 'wake_eo')) {
    return 'Experimental HMC v4 changes N3 slow waves. N1, N2 and REM use HMC v3 spectra.';
  }
  if (model === 'regional-v5' && states.some(s => s !== 'wake_ec' && s !== 'wake_eo')) {
    return 'Experimental Regional v5 changes only N3 relative to HMC v4. Participant traits apply to N3 only.';
  }
  if (model === 'traveling-v6' && states.some(s => s !== 'wake_ec' && s !== 'wake_eo')) {
    return 'Experimental Traveling v6 changes continuous N3 activity. It retains Regional v5 participant traits and event timing.';
  }
  if (model === 'adaptive-v7' && states.some(s => s !== 'wake_ec' && s !== 'wake_eo')) {
    return 'Experimental Adaptive v7 changes N3 activity and adds participant-specific sigma gain. Event timing stays unchanged.';
  }
  if (model === 'individual-v8' && states.some(s => s !== 'wake_ec' && s !== 'wake_eo')) {
    return 'Experimental Individual v8 uses separate frontal and posterior N3 sigma gains. Event timing stays unchanged.';
  }
  return undefined;
}

type RespirationTruth = ComposeResult['truth']['respiration'];
type CardiacTruth = ComposeResult['truth']['cardiac'];
type EventPhaseSummary = ComposeResult['truth']['eventPhaseSummaries'];
type InfraSlowTruth = ComposeResult['truth']['infraSlow'];

/** Variable-length physiology is written once per run, never copied into every epoch. */
export interface RunPhysiologyTruth {
  readonly schemaVersion: number;
  readonly respiration: RespirationTruth;
  readonly cardiac: CardiacTruth;
  readonly eventPhaseSummaries: EventPhaseSummary;
  /** Complete source-level ISF truth, or null when the matched mechanism-off arm is used. */
  readonly infraSlow: InfraSlowTruth | null;
}

/** Ground truth as INJECTED, not as recovered. The harness compares against this. */
export interface InjectedTruth {
  /** The fitted spectral model is applied to sleep only. Wake retains the reference model. */
  readonly spectralModel?: SleepModel;
  /** N3 models from HMC v4 onward. The recipe applies before event gain/suppression. */
  readonly slowWaveModel?: SlowWaveModel;
  /** N3 models from Regional v5 onward. Resolved participant and regional settings for this run. */
  readonly regionalModel?: RegionalTruth;
  /** Frozen v6 base. For v7 and later, adaptiveModel.recipe.flatten and baseWaveShare replace flatten and waveShare. */
  readonly travelingModel?: TravelingRecipe;
  /** Adaptive v7 N3 and later. Individual v8 holds this base sigma gain at unity. */
  readonly adaptiveModel?: AdaptiveTruth;
  /** Individual v8 N3 only. Frozen recipe and resolved participant gains. */
  readonly individualModel?: IndividualTruth;
  /** Resolved source scales before the common SNR gain, present for the fitted model. */
  readonly backgroundRmsUv?: number;
  /** Aperiodic exponent actually used for synthesis, per state. */
  readonly chi: number;
  /** Knee parameter k. Knee frequency is k^(1/chi). Encodes the ~20 Hz knee only (D3). */
  readonly knee: number;
  /** Every aperiodic component actually synthesized, including its share of background variance. */
  readonly aperiodicComponents: readonly {
    chi: number;
    knee: number;
    rmsFraction: number;
  }[];
  /** Mix parameter in dB relative to `snr_nominal`. */
  readonly snrDb: number;
  /** Respiration-chi modulation depth in chi units, 0 when the mechanism is off. */
  readonly chiModDepth: number;
  /** State-specific phi_0 in chi(t) = chi_state + A*cos(phi_resp - phi_0). */
  readonly chiModPhi0: number;
  /** Lead-field-derived modulation-depth loading, in channel order. */
  readonly chiSpatialLoading: readonly number[];
  /** Periodic log-amplitude coupling actually applied to each represented rhythm. */
  readonly periodicModulations: readonly {
    generator: string;
    band: readonly [number, number];
    rmsUv?: number;
    depth: number;
    phi0: number;
  }[];
  /** Respiration frequency in Hz. */
  readonly respFreq: number;
  /** Respiratory event-hazard configuration; realized marker phase lives on each event. */
  readonly respEventCoupling: {
    enabled: boolean;
    soPreferredPhase: number;
    soHazardKappa: number;
    fastSpindlePreferredPhase: number;
    fastSpindleHazardKappa: number;
    slowSpindleHazardKappa: number;
  };
  /** Compact run summary; the variable-length breath list lives in `physiologyFile`. */
  readonly respiration: Omit<RespirationTruth, 'breaths'>;
  /** Compact run summary; R peaks and RR intervals live in `physiologyFile`. */
  readonly cardiac: Omit<CardiacTruth, 'rPeaksS' | 'rrIntervalsS'>;
  /** Circular summaries of event markers whose respiratory phases are in the event list. */
  readonly eventPhaseSummaries: EventPhaseSummary;
  /**
   * Compact ISF index. Per-mode amplitudes and modulation depths live once in
   * `physiologyFile`, avoiding a large copy in every epoch sidecar.
   */
  readonly infraSlow: null | {
    readonly fixture: boolean;
    readonly profile: 'explicit_fixture' | 'provisional_release';
    readonly extrapolated: boolean;
    readonly sourceModeIds: readonly string[];
    readonly modulationTargets: readonly string[];
    readonly electrodeDriftEnabled: boolean;
  };
  /** Run-relative path to detailed physiology truth, stored once rather than per epoch. */
  readonly physiologyFile: 'physiology.json';
  /**
   * Frequency of an INDEPENDENT chi modulator, decoupled from respiration. Non-null only in
   * the G4 fixture: harness section 5 requires modulating chi at f1 while respiration runs at
   * f2, and Build Plan section 5.2 defines chi(t) as driven by respiration, so this capability
   * exists nowhere in the shipped UI. See DECISIONS D8.
   */
  readonly independentChiModFreq: number | null;
  /** Static templates before any regionalModel transform. Each event carries its realized weights. */
  readonly projectionWeights: Readonly<Record<string, readonly number[]>>;
  /**
   * Which respiratory mechanisms were enabled (Build Plan 5.1 a/b/c).
   *
   * FIVE FLAGS FOR FOUR MECHANISMS, because (c) has two halves that behave differently
   * enough that recording them as one would lose the distinction the sidecar exists to
   * preserve: `amplitudeModulation` moves 0.5-4 Hz power, which overlaps chi-hat's 2-8 Hz low
   * band and therefore produces a legitimate line at the respiratory rate, while
   * `chiModulation` acts on the spectral slope. G4's fixture needs the first OFF and the
   * second ON; a reader who cannot tell them apart cannot reproduce the gate.
   */
  readonly respMechanisms: {
    movementArtifact: boolean;
    rmbo: boolean;
    amplitudeModulation: boolean;
    chiModulation: boolean;
    eventTiming: boolean;
  };
  /**
   * True when graphoelements were omitted from the channel mix (G3's matched null).
   *
   * RECORDED RATHER THAN INFERRED. The event list still describes what would have been
   * injected, so a reader comparing events against the signal would find every one of them
   * missing and have no way to tell a deliberate null from a broken generator.
   */
  readonly graphoelementsSuppressed: boolean;
  /** Linear voltage gain for event replay. Zero under suppression. */
  readonly graphoelementGain: number;
}

export interface EpochSidecar {
  readonly schemaVersion: number;
  readonly epochIndex: number;
  /** Seconds from the start of the run. */
  readonly tStart: number;
  readonly duration: number;
  readonly fs: number;
  readonly channels: readonly string[];
  readonly state: StateId;
  readonly truth: InjectedTruth;
  /** Events overlapping this epoch. The full list is also written at run level. */
  readonly events: readonly GeneratedEvent[];
  /** Row-major shape of signal.f64: [channels, samples]. */
  readonly shape: readonly [number, number];
  readonly dtype: 'float64';
  readonly byteOrder: 'little';
  readonly units: 'uV';
}

export interface RunManifest {
  readonly schemaVersion: number;
  readonly generatorVersion: string;
  readonly seed: number;
  readonly state: StateId;
  readonly csv: boolean;
  readonly rng: typeof RNG_IDENTITY;
  readonly fs: number;
  readonly channels: readonly string[];
  readonly referenceChannels: readonly string[];
  readonly nEpochs: number;
  readonly epochDuration: number;
  /**
   * Digest of gen/registry.json. Golden baselines are keyed by generator version AND this,
   * because the registry drives generated output as directly as the code does — a registry
   * edit changes golden values without a code change.
   */
  readonly registryDigest: string;
  readonly stateSourceKind: string;
  readonly configuration: { readonly profile: string; readonly options: Readonly<Record<string, unknown>> };
  readonly provenance: {
    readonly registrySha256: string;
    readonly projectionSha256: string;
    readonly montageSha256: string;
    readonly implementationSha256: string;
    readonly calibrationSha256: string;
  };
  readonly createdBy: string;
}

/** The exporter and batch verifier derive the full manifest from the same recipe. */
export function makeRunManifest(
  recipe: Pick<RunManifest, 'seed' | 'state' | 'csv' | 'nEpochs' | 'configuration' | 'provenance'>,
): RunManifest {
  return {
    ...defaultManifestFields(), ...recipe,
    fs: scalarValue('fs'), channels: ALL_CHANNELS, referenceChannels: electrodeSet('reference_channels'),
    epochDuration: scalarValue('epoch_display'), stateSourceKind: 'fixed',
    registryDigest: recipe.provenance.registrySha256.slice(0, 16),
  };
}

/** Channels x samples, row-major, float64 little-endian. */
export function encodeSignal(signal: readonly Float64Array[]): Buffer {
  const nCh = signal.length;
  if (nCh === 0) throw new Error('epoch_dir: no channels');
  const nSamp = signal[0]!.length;
  if (!nSamp) throw new Error('epoch_dir: no samples');
  for (const ch of signal) {
    if (ch.length !== nSamp) throw new Error('epoch_dir: ragged channels');
    if (!ch.every(Number.isFinite)) throw new Error('epoch_dir: non-finite signal');
  }
  const flat = new Float64Array(nCh * nSamp);
  for (let c = 0; c < nCh; c++) flat.set(signal[c]!, c * nSamp);
  // Node is little-endian on every platform this ships to; assert rather than assume.
  if (new Uint8Array(new Float64Array([1]).buffer)[7] === 0x3f) {
    return Buffer.from(flat.buffer, flat.byteOffset, flat.byteLength);
  }
  throw new Error('epoch_dir: big-endian host is unsupported');
}

/** Human-readable projection. NEVER read back by a gate — see the note at the top. */
export function encodeCsv(
  signal: readonly Float64Array[],
  channels: readonly string[],
): string {
  const nSamp = signal[0]!.length;
  const lines: string[] = [channels.join(',')];
  for (let i = 0; i < nSamp; i++) {
    const row = new Array<string>(signal.length);
    for (let c = 0; c < signal.length; c++) row[c] = signal[c]![i]!.toPrecision(9);
    lines.push(row.join(','));
  }
  return lines.join('\n') + '\n';
}

export interface EpochWrite {
  readonly signal: readonly Float64Array[];
  readonly sidecar: EpochSidecar;
}

// JSON.stringify silently replaces nonfinite values with null. Only explicit null is valid.
function finite(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('epoch_dir: non-finite metadata');
  return value;
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(value, finite, 2) + '\n', { flag: 'wx' });
}

function epochName(index: number): string {
  return `epoch_${String(index).padStart(5, '0')}`;
}

export function writeEpoch(runDir: string, epoch: EpochWrite, options: { csv?: boolean } = {}): string {
  const dir = join(runDir, epochName(epoch.sidecar.epochIndex));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'signal.f64'), encodeSignal(epoch.signal), { flag: 'wx' });
  if (options.csv !== false) writeFileSync(join(dir, 'signal.csv'), encodeCsv(epoch.signal, epoch.sidecar.channels), { flag: 'wx' });
  writeJson(join(dir, 'sidecar.json'), epoch.sidecar);
  return dir;
}

export function writeManifest(runDir: string, manifest: RunManifest): void {
  mkdirSync(runDir, { recursive: true });
  writeJson(join(runDir, 'manifest.json'), manifest);
}

export function writeEventList(runDir: string, list: EventList): void {
  mkdirSync(runDir, { recursive: true });
  writeJson(join(runDir, 'events.json'), list);
}

export function writePhysiologyTruth(runDir: string, truth: RunPhysiologyTruth): void {
  mkdirSync(runDir, { recursive: true });
  writeJson(join(runDir, 'physiology.json'), truth);
}

function assertContents(dir: string, files: string[], directories: string[] = []): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  const allowedFiles = new Set(files), allowedDirectories = new Set(directories);
  if (entries.length !== files.length + directories.length ||
      entries.some(e => !(e.isDirectory() && allowedDirectories.has(e.name)) &&
                        !(e.isFile() && allowedFiles.has(e.name)))) {
    throw new Error(`Unexpected or missing record files in ${basename(dir)}`);
  }
}

interface CheckedFile { path: string; bytes: number; sha256: string }

function describe(path: string, bytes: Buffer): CheckedFile {
  return { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function validSlowWaveModel(model: SlowWaveModel | undefined, fs: number): boolean {
  if (!model || Object.keys(model).length !== Object.keys(N3_MODEL).length) return false;
  try { validateSlowModel(model); }
  catch { return false; }
  const interval = model.envelopeKnotS * fs;
  return interval >= 1 && Number.isFinite(interval) && model.ratePerMin <= fs * 60;
}

/** Only publication may mint a receipt. All other readers require the original. */
export function validateEpochDirectory(dir: string, expected: RunManifest, completed = false): CheckedFile[] {
  return inspectRecord(dir, expected, completed, false);
}

/** Analysis consumes only the byte buffers that passed verification. */
export function readVerifiedSignals(dir: string, manifest: RunManifest): Float64Array[] {
  const samples = epochSamples();
  const total = manifest.nEpochs * samples;
  if (!Number.isSafeInteger(manifest.nEpochs) || manifest.nEpochs < 1 ||
      manifest.fs !== scalarValue('fs') || !isDeepStrictEqual(manifest.channels, ALL_CHANNELS) ||
      manifest.epochDuration !== scalarValue('epoch_display') || manifest.schemaVersion !== EPOCH_SCHEMA_VERSION) {
    throw new Error('Invalid or unsupported record manifest');
  }
  assertSignalDimensions(total, manifest.fs, 0);
  const channels = ALL_CHANNELS.map(() => new Float64Array(total));
  const completion = join(dir, 'complete.json');
  const completed = !!lstatSync(completion, { throwIfNoEntry: false });
  const files = inspectRecord(dir, manifest, completed, false, channels);
  if (completed) {
    const receipt = JSON.parse(readFileSync(completion, 'utf8'), finite);
    if (receipt.schemaVersion !== 1 || !isDeepStrictEqual(files, receipt.files) ||
        receipt.bytes !== files.reduce((sum, f) => sum + f.bytes, 0)) {
      throw new Error('Batch receipt checksum mismatch');
    }
  }
  return channels;
}

function inspectRecord(
  dir: string, expected: RunManifest, completed: boolean, publishing: boolean,
  destination?: Float64Array[],
): CheckedFile[] {
  // Hash the buffers used for validation, avoiding a second pass over every signal.
  const files: CheckedFile[] = [];
  function read(name: string): Buffer {
    const bytes = readFileSync(join(dir, name));
    files.push(describe(name, bytes));
    return bytes;
  }
  function readJson<T>(name: string): T {
    return JSON.parse(read(name).toString('utf8'), finite) as T;
  }
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected an ordinary record directory');
  const { channels, nEpochs, fs, epochDuration, state, csv, schemaVersion } = expected;
  const names = ['manifest.json', 'events.json', 'physiology.json'];
  if (!publishing) names.push('checksums.json');
  if (completed) names.push('complete.json');
  assertContents(dir, names, Array.from({ length: nEpochs }, (_, i) => epochName(i)));
  const manifest = readJson<RunManifest>('manifest.json');
  // Serializing also normalizes JSON's representation of negative zero.
  if (!isDeepStrictEqual(manifest, JSON.parse(JSON.stringify(expected, finite)))) {
    throw new Error('Record manifest does not match its recipe');
  }
  const { spectralModel: requestedModel, participantSeed } = manifest.configuration.options;
  if (requestedModel !== undefined && !isFittedSpectralModel(requestedModel)) throw new Error('Invalid spectral model');
  checkParticipantSeed(participantSeed, requestedModel);
  if ((requestedModel === 'traveling-v6' || requestedModel === 'adaptive-v7' || requestedModel === 'individual-v8') &&
      (schemaVersion !== EPOCH_SCHEMA_VERSION || manifest.generatorVersion !== GENERATOR_VERSION)) {
    throw new Error(`${requestedModel} requires the matching generator and epoch schema`);
  }
  const appliedModel = state === 'wake_eo' || state === 'wake_ec' ? undefined : requestedModel;
  const individual = state === 'n3' && appliedModel === 'individual-v8';
  const adaptive = individual || (state === 'n3' && appliedModel === 'adaptive-v7');
  const traveling = adaptive || (state === 'n3' && appliedModel === 'traveling-v6');
  const regional = state === 'n3' && isRegionalModel(appliedModel);
  const usesSlowWaveModel = regional || (state === 'n3' && appliedModel === 'hmc-v4');
  let firstSlowWaveModel: InjectedTruth['slowWaveModel'];
  let firstRegionalModel: InjectedTruth['regionalModel'];
  const events = readJson<EventList>('events.json');
  const physiology = readJson<RunPhysiologyTruth>('physiology.json');
  if (events.schemaVersion !== EVENT_SCHEMA_VERSION || !Array.isArray(events.events) ||
      physiology.schemaVersion !== schemaVersion || !Array.isArray(physiology.respiration?.breaths) ||
      !Array.isArray(physiology.cardiac?.rPeaksS) || !physiology.cardiac.rPeaksS.length ||
      !Array.isArray(physiology.cardiac.rrIntervalsS) ||
      physiology.cardiac.rPeaksS.length !== physiology.cardiac.rrIntervalsS?.length) {
    throw new Error('Invalid event or physiology truth');
  }
  const { rPeaksS: peaks, rrIntervalsS: intervals } = physiology.cardiac;
  const duration = nEpochs * epochDuration;
  for (const [k, peak] of peaks.entries()) {
    const rr = intervals[k]!;
    // RR is the interval *following* this peak. The last beat schedules a
    // successor outside the record. Allow only roundoff in sample-to-second conversion.
    const tolerance = 16 * Number.EPSILON * Math.max(duration, 1);
    if (!Number.isFinite(peak) || peak < 0 || peak >= duration || !Number.isFinite(rr) || rr <= 0 ||
        (k + 1 < peaks.length ? peaks[k + 1]! <= peak || Math.abs(peaks[k + 1]! - peak - rr) > tolerance
                              : peak + rr < duration - tolerance)) {
      throw new Error('Inconsistent R peaks and RR intervals');
    }
  }
  const meanHr = 60 / (intervals.reduce((sum, rr) => sum + rr, 0) / intervals.length);
  if (!Number.isFinite(meanHr) || !Number.isFinite(physiology.cardiac.meanHrBpm) ||
      Math.abs(meanHr - physiology.cardiac.meanHrBpm) > 1e-12 * meanHr) {
    throw new Error('Cardiac mean rate differs from the RR schedule');
  }
  const n = epochSamples();
  const epochFiles = csv ? ['signal.f64', 'sidecar.json', 'signal.csv'] : ['signal.f64', 'sidecar.json'];
  for (let i = 0; i < nEpochs; i++) {
    const epoch = join(dir, epochName(i));
    assertContents(epoch, epochFiles);
    const meta = readJson<EpochSidecar>(epochName(i) + '/sidecar.json');
    const slowWaveModel = meta.truth?.slowWaveModel;
    if (i === 0) firstSlowWaveModel = slowWaveModel;
    if ((usesSlowWaveModel ? !validSlowWaveModel(slowWaveModel, fs) : slowWaveModel !== undefined) ||
        !isDeepStrictEqual(slowWaveModel, firstSlowWaveModel)) {
      throw new Error(`Invalid slow-wave model in ${epochName(i)}`);
    }
    const regionalModel = meta.truth?.regionalModel;
    if (i === 0) firstRegionalModel = regionalModel;
    if ((regional ? !validateRegionalTruth(regionalModel, participantSeed)
                  : regionalModel !== undefined) ||
        !isDeepStrictEqual(regionalModel, firstRegionalModel)) {
      throw new Error(`Invalid regional model in ${epochName(i)}`);
    }
    // Even a consistent edit across every epoch must match the frozen v6 recipe.
    if (!isDeepStrictEqual(meta.truth?.travelingModel, traveling ? TRAVELING_MODEL : undefined) ||
        (traveling && !isDeepStrictEqual(slowWaveModel, N3_MODEL))) {
      throw new Error(`Invalid traveling model in ${epochName(i)}`);
    }
    const adaptiveModel = meta.truth?.adaptiveModel;
    if (adaptive ? !validateAdaptiveTruth(adaptiveModel, individual ? undefined : participantSeed) : adaptiveModel !== undefined) {
      throw new Error(`Invalid adaptive model in ${epochName(i)}`);
    }
    const individualModel = meta.truth?.individualModel;
    if (individual ? !validateIndividualTruth(individualModel, participantSeed) : individualModel !== undefined) {
      throw new Error(`Invalid individual model in ${epochName(i)}`);
    }
    if (meta.schemaVersion !== schemaVersion || meta.epochIndex !== i || meta.tStart !== i * epochDuration ||
        meta.duration !== epochDuration || meta.fs !== fs || meta.state !== state ||
        meta.dtype !== 'float64' || meta.byteOrder !== 'little' || meta.units !== 'uV' ||
        !isDeepStrictEqual(meta.channels, channels) || !isDeepStrictEqual(meta.shape, [channels.length, n]) ||
        meta.truth?.physiologyFile !== 'physiology.json' || meta.truth.snrDb !== expected.configuration.options.snrDb ||
        meta.truth.spectralModel !== appliedModel ||
        (appliedModel !== undefined && (typeof meta.truth.backgroundRmsUv !== 'number' ||
          meta.truth.backgroundRmsUv <= 0 || !meta.truth.periodicModulations?.length ||
          !meta.truth.periodicModulations.every(o => typeof o.rmsUv === 'number' && o.rmsUv >= 0))) ||
        !isDeepStrictEqual(meta.events, eventsInWindow(events, i * epochDuration, (i + 1) * epochDuration))) {
      throw new Error(`Invalid metadata in ${epochName(i)}`);
    }
    const data = read(epochName(i) + '/signal.f64');
    if (data.length !== channels.length * n * 8) throw new Error(`Invalid signal size in ${epochName(i)}`);
    const samples = new Float64Array(data.buffer, data.byteOffset, channels.length * n);
    if (!samples.every(Number.isFinite)) {
      throw new Error(`Non-finite signal in ${epochName(i)}`);
    }
    destination?.forEach((channel, c) => channel.set(samples.subarray(c*n, (c+1)*n), i*n));
    if (csv && !read(epochName(i) + '/signal.csv').length) throw new Error(`Empty CSV in ${epochName(i)}`);
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const receipt = { schemaVersion: 1, files, bytes: files.reduce((sum, f) => sum + f.bytes, 0) };
  const receiptPath = join(dir, 'checksums.json');
  if (publishing) {
    writeJson(receiptPath, receipt);
    return files;
  }
  const raw = readFileSync(receiptPath);
  if (!isDeepStrictEqual(JSON.parse(raw.toString('utf8'), finite), receipt)) {
    throw new Error('Checksum mismatch in record. Preserve the original for inspection.');
  }
  // Include this receipt itself when binding the record to a batch job.
  return [describe('checksums.json', raw), ...files];
}

/** Return true only for an existing, ordinary, empty directory. Never adopt old output. */
export function checkExportDestination(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory() || readdirSync(path).length !== 0) {
    throw new Error('Export destination must be absent or an empty directory. Existing files were preserved.');
  }
  return true;
}

/** Windows can briefly hold a handle on a newly validated file. Retry the same rename only.
 * There is no copy/delete fallback and a competing directory always stops publication.
 */
export function publishStagedDirectory(stage: string, out: string): void {
  for (let attempt = 0; ; attempt++) {
    if (lstatSync(out, { throwIfNoEntry: false })) throw new Error('Publication destination already exists');
    try {
      renameSync(stage, out);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || attempt >= 5 ||
          (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * 2 ** attempt);
    }
  }
}

/** Publish by a single same-filesystem rename. Never expose partially written epochs. */
export function publishEpochDirectory(destination: string, manifest: RunManifest, write: (stage: string) => void): void {
  const out = resolve(destination);
  const hadEmptyDirectory = checkExportDestination(out);
  const parent = dirname(out);
  mkdirSync(parent, { recursive: true });
  // Interrupted batch workers must leave their temporary data under a countable partial name.
  const prefix = basename(out).startsWith('.partial-record_') ? basename(out) + '-' : '.eegsim-stage-';
  // On Windows mkdtemp needs an explicit long-path prefix. Keep the original parent
  // spelling for the sibling check in cleanup and for the writer.
  const temporary = mkdtempSync(toNamespacedPath(join(parent, prefix)));
  const stage = join(parent, basename(temporary));
  let published = false, removedEmptyDirectory = false;
  try {
    writeManifest(stage, manifest);
    write(stage);
    inspectRecord(stage, manifest, false, true);
    if (checkExportDestination(out)) {
      if (!hadEmptyDirectory) throw new Error('Export destination appeared while writing');
      // Windows cannot rename over an existing directory. rmdir refuses nonempty directories.
      rmdirSync(out);
      removedEmptyDirectory = true;
    }
    publishStagedDirectory(stage, out);
    published = true;
  } finally {
    if (!published) {
      if (removedEmptyDirectory && !lstatSync(out, { throwIfNoEntry: false })) mkdirSync(out);
      // Only the unique sibling created by this invocation can be cleaned up.
      if (dirname(stage) === parent && stage !== out && basename(stage).startsWith(prefix)) {
        rmSync(stage, { recursive: true, force: true });
      }
    }
  }
}

/** Samples per epoch, from the registry. */
export function epochSamples(): number {
  return scalarValue('fs') * scalarValue('epoch_display');
}

export function defaultManifestFields(): Pick<RunManifest, 'schemaVersion' | 'generatorVersion' | 'rng' | 'createdBy'> {
  return {
    schemaVersion: EPOCH_SCHEMA_VERSION,
    generatorVersion: GENERATOR_VERSION,
    rng: RNG_IDENTITY,
    createdBy: 'eegsim-export',
  };
}
