/**
 * Replay compatibility rules shared by Project JSON, Experiment ZIP, and Lab reports.
 *
 * Separating `REPLAY_VERSION` from `package.json`'s patch version allows UI/documentation
 * patch releases (e.g. 1.1.0 -> 1.1.1) to reopen archives without breaking byte-exact
 * replay, while still failing closed on incompatible major/minor or algorithm changes.
 */
import pkg from '../../package.json' with { type: 'json' };

export const REPLAY_VERSION = 2; // @lit-ok replay compatibility epoch for symmetric tanh FastICA

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function majorMinor(version: unknown): string | null {
  if (typeof version !== 'string') return null;
  const match = SEMVER.exec(version);
  return match ? `${match[1]}.${match[2]}` : null;
}

const CURRENT_SERIES = majorMinor(pkg.version);
if (!CURRENT_SERIES) throw new Error('Invalid application semver in package.json');

/** Same major.minor series (patch bumps stay replay-compatible). */
export function sameSeries(version: unknown): boolean {
  return majorMinor(version) === CURRENT_SERIES;
}

/** Package ZIP compatibility: requires matching replayVersion and major.minor series. */
export function compatiblePackage(app: unknown, replayVersion: unknown): boolean {
  return replayVersion === REPLAY_VERSION && sameSeries(app);
}

/** Project JSON compatibility: current series/replayVersion, plus legacy 0.50.0 and 1.0.0
 * files (whose excluded ICA directions are still verified map-for-map before opening). */
export function compatibleProject(app: unknown, replayVersion: unknown): boolean {
  if (replayVersion !== undefined && replayVersion !== REPLAY_VERSION) return false;
  return sameSeries(app) || app === '0.50.0' || app === '1.0.0';
}

/** Lab report compatibility: current series/replayVersion, plus legacy 0.23.0/0.50.0/1.0.0. */
export function compatibleLabReport(app: unknown, replayVersion: unknown): { ok: boolean; legacyNoTimeline: boolean } {
  if (replayVersion !== undefined && replayVersion !== REPLAY_VERSION) {
    return { ok: false, legacyNoTimeline: false };
  }
  if (sameSeries(app) || app === '0.50.0' || app === '1.0.0') {
    return { ok: true, legacyNoTimeline: false };
  }
  if (app === '0.23.0') return { ok: true, legacyNoTimeline: true };
  return { ok: false, legacyNoTimeline: false };
}
