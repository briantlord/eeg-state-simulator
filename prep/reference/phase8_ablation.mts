/**
 * Paired, fixed-schedule N3 voltage experiment. Run from the repository root:
 * node --experimental-strip-types --no-warnings prep/reference/phase8_ablation.mts
 * No human recordings. The only file written is prep/out/phase8/ablation.json.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bandEdges, scalarValue, provisionalValue, GENERATOR_VERSION } from '../../src/core/registry.ts';
import { releasedOptions, RELEASE_CALIBRATION } from '../../src/core/release.ts';
import { composeState, releasedInfraSlowTemporalConfig } from '../../src/core/generators/compose.ts';
import { balancedSlowWave } from '../../src/core/generators/slowWaveShape.ts';
import { replayEventWaveform } from '../../src/core/generators/graphoelements.ts';
import { synthesizeInfraSlow, scaleInfraSlowSource } from '../../src/core/generators/infraslow.ts';
import { ALL_CHANNELS, CHANNELS, modesOf, projectInto } from '../../src/core/generators/projection.ts';
import { modelFingerprint } from '../../src/io/provenance.ts';
import { applyReference } from '../../src/analysis/referencing.ts';
import { welch } from '../../src/analysis/psd.ts';

const fs = scalarValue('fs'), seconds = 512, n = fs * seconds;
const shape = {
  version: 'balanced-v1', riseFraction: scalarValue('so_balanced_rise_fraction'),
  negativeFraction: scalarValue('so_balanced_negative_fraction'), signedAreaUvS: 0,
} as const;
const modes = modesOf('isf_frontomedial');
const amplitude = provisionalValue('isf_cortical_rms_nrem');
const bands = [bandEdges('isf1_band'), bandEdges('isf2_band')];
const electrodes = ['Fz', 'Cz', 'Pz'];
const references = ['average', 'linked-mastoid'] as const;
const seedCount = 24;
const gain = 10 ** (RELEASE_CALIBRATION.value_db / 20);
const participantSeed = 78501;
const buffers = () => ALL_CHANNELS.map(() => new Float64Array(n));
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

function powers(x: Float64Array) {
  const { power } = welch(x, fs, n, 0);
  return bands.map(({ lo, hi }) => {
    let sum = 0;
    for (let k = Math.ceil(lo * seconds); k / seconds < hi; k++) sum += power[k]!;
    assert.ok(Number.isFinite(sum) && sum >= 0);
    return sum / seconds;
  });
}

// Disable the released modulation only. Switching off the whole ISF generator would
// redistribute the background variance. Instead subtract its exact projected voltage.
function experiment(seed: number, fitted: boolean) {
  const opts = fitted ? { spectralModel: 'individual-v8' as const, participantSeed } : {};
  const on = composeState(seed, 'n3', n, fs, releasedOptions(opts));
  const off = composeState(seed, 'n3', n, fs, releasedOptions({ ...opts, infraSlowModulation: false }));
  for (const key of ['events','ecg','respirationBelt','respirationPhase','rPeaks'] as const) {
    assert.deepEqual(on[key], off[key], 'Unmatched ' + key);
  }
  for (const run of [on, off]) {
    assert.equal(run.truth.graphoelementGain, gain);
    const sources = run.truth.infraSlow!.sourceModes;
    assert.deepEqual(sources.map(m => m.sourceId), modes);
    assert.ok(sources.every(m => m.requestedAdditiveRmsUv === amplitude));
  }
  assert.ok(on.truth.infraSlow!.modulation.length > 0);
  assert.equal(off.truth.infraSlow!.modulation.length, 0);
  const config = releasedInfraSlowTemporalConfig();
  const drivers = synthesizeInfraSlow(seed, modes, n, config, fs);
  const additive = buffers(), legacy = buffers(), balanced = buffers();
  for (const id of modes) {
    const { signal } = scaleInfraSlowSource(drivers[id]!, amplitude, config.isf1VarianceFraction);
    projectInto(additive, signal, id);
  }
  let count = 0, maxAbsArea = 0, maxRiseError = 0;
  for (const e of on.events) {
    if (e.type !== 'slow_oscillation') continue;
    const old = replayEventWaveform(e), m = old.length;
    const alt = balancedSlowWave(m, 2 * e.amplitude, shape);
    const rise = alt.indexOf(Math.max(...alt)) - alt.indexOf(Math.min(...alt));
    maxRiseError = Math.max(maxRiseError, Math.abs(rise - m * shape.riseFraction));
    maxAbsArea = Math.max(maxAbsArea, Math.abs(alt.reduce((s, v) => s + v, 0) / fs));
    count++;
    const { startSample, weights, delaySamples } = e.projection;
    for (const [c, w] of weights.entries()) {
      const start = startSample + delaySamples[c]!;
      for (let j = Math.max(0, -start); j < m && start + j < n; j++) {
        legacy[c]![start+j]! += w * old[j]! * gain;
        balanced[c]![start+j]! += w * alt[j]! * gain;
      }
    }
  }
  assert.ok(count > 0 && maxAbsArea < 1e-9 && maxRiseError <= 0.5000001);
  const cells = [];
  for (const ref of references) {
    const [onRef, offRef, aRef, lRef, bRef] = [on.channels, off.channels, additive, legacy, balanced]
      .map(x => applyReference(x, ref).channels);
    for (const electrode of electrodes) {
      const c = CHANNELS.indexOf(electrode);
      const y = onRef![c]!, z = offRef![c]!, a = aRef![c]!, l = lRef![c]!, b = bRef![c]!;
      const delta = y.map((v, i) => v - z[i]!);
      const base = z.map((v, i) => v - a[i]! - l[i]!);
      const single = [base, a, delta, l, b].map(powers);
      // Mask bits 1, 2, 4 turn on S (slow-event voltage), A (additive ISF)
      // and M (the paired gain intervention). Keep all other event types.
      const released: number[][] = [], trial: number[][] = [];
      for (let mask = 0; mask < 8; mask++) {
        const residual = base.map((v, i) => v + (mask & 2 ? a[i]! : 0) + (mask & 4 ? delta[i]! : 0));
        if (mask & 1) {
          released.push(powers(residual.map((v, i) => v + l[i]!)));
          trial.push(powers(residual.map((v, i) => v + b[i]!)));
        } else {
          const p = powers(residual);
          released.push(p);
          trial.push(p);
        }
      }
      const direct = powers(y);
      for (const k of bands.keys()) {
        assert.ok(Math.abs(released[7]![k]! - direct[k]!) < 1e-9);
        const extract = (x: number[][]) => x.map(v => v[k]!);
        cells.push({ ref, electrode, band: k + 1, isolated: extract(single),
          released: extract(released), balanced: extract(trial) });
      }
    }
  }
  return { seed, model: fitted ? 'individual-v8' : 'reference', count, maxAbsArea, maxRiseError,
    eventSha256: sha(JSON.stringify(on.events)), cells };
}

type Trial = ReturnType<typeof experiment>;
function median(x: number[]): number {
  assert.ok(x.length === seedCount && x.every(Number.isFinite));
  const a = x.slice().sort((u,v) => u - v);
  return (a[seedCount/2 - 1]! + a[seedCount/2]!) / 2;
}
function summarize(rows: Trial[]) {
  return rows[0]!.cells.map(({ ref, electrode, band }, i) => {
    const cells = rows.map(row => row.cells[i]!);
    function paired(kind: 'released' | 'balanced', idx: number) {
      const values = cells.map(x => x[kind]);
      // A two-way effect is the difference of the two conditional differences.
      // This contains the cross power; it can have either sign.
      const interaction = (a: number,b: number) => median(values.map(p => p[a|b]! - p[a]! - p[b]! + p[0]!));
      const ratios = cells.map(x => x.isolated[idx]! / x.isolated[1]!);
      for (const p of values) {
        const triple = p[7]! - p[6]! - p[5]! - p[3]! + p[4]! + p[2]! + p[1]! - p[0]!;
        assert.ok(Math.abs(triple) < 1e-9, 'Power must close under linear superposition');
      }
      return {
        isolatedEvent: median(cells.map(x => x.isolated[idx]!)), ratio: median(ratios),
        eventExceedsAdditive: ratios.filter(r => r > 1).length,
        total: median(values.map(p => p[7]!)),
        allMinusMuted: [1,2,4].map(bit => median(values.map(p => p[7]! - p[7-bit]!))),
        interactions: [interaction(1,2), interaction(1,4), interaction(2,4)],
      };
    }
    return { ref, electrode, band,
      isolatedAdditive: median(cells.map(x => x.isolated[1]!)),
      isolatedGainDifference: median(cells.map(x => x.isolated[2]!)),
      released: paired('released', 3), balanced: paired('balanced', 4),
      pairedTotalChange: median(cells.map(x => x.balanced[7]! - x.released[7]!)),
    };
  });
}

assert.deepEqual(modelFingerprint(), RELEASE_CALIBRATION.fingerprint, 'Recalibrate first');
const self = fileURLToPath(import.meta.url);
if (process.argv[2] === '--case') {
  const id = Number(process.argv[3]);
  assert.ok(Number.isInteger(id) && id >= 0 && id < 2 * seedCount);
  console.log(JSON.stringify(experiment(1 + id % seedCount, id >= seedCount)));
} else {
  assert.equal(process.argv.length, 2);
  const rows: Trial[] = [];
  const launch = promisify(execFile);
  let next = 0;
  async function worker() {
    while (next < 2 * seedCount) {
      const i = next++;
      const { stdout } = await launch(process.execPath,
        ['--experimental-strip-types', '--no-warnings', self, '--case', String(i)]);
      rows[i] = JSON.parse(stdout);
      console.log('Measured case', i + 1, 'of', 2 * seedCount);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  const report = {
    version: GENERATOR_VERSION, node: process.version, platform: process.platform,
    generator: RELEASE_CALIBRATION.fingerprint, analysisSha256: sha(readFileSync(self, 'utf8').replaceAll('\r\n','\n')),
    state: 'n3', seconds, fs, bands, electrodes, references, shape, amplitude, gain,
    participantSeed, seedCount, events: rows.reduce((s, r) => s + r.count, 0),
    maxAbsAreaUvS: Math.max(...rows.map(r => r.maxAbsArea)), maxRiseErrorSamples: Math.max(...rows.map(r => r.maxRiseError)),
    method: 'Mean-removed Hann periodogram, whole record. Include lower edge and exclude upper. Powers and signed differences in uV^2. Seed medians of paired quantities.',
    intervention: 'Retain onset, duration, nominal peak-to-peak, gain and projection. Replace only slow oscillations. Preserve all other events and the background budget. The re-anchored generator is a separate intervention.',
    layout: { isolated: ['residual', 'A', 'M', 'S released', 'S balanced'],
      masks: ['residual', '+S', '+A', '+SA', '+M', '+SM', '+AM', '+SAM'],
      allMinusMuted: ['S','A','M'], interactions: ['SA','SM','AM'],
      S: 'slow-oscillation voltage', A: 'additive infra-slow voltage', M: 'paired gain-on minus gain-off voltage' },
    summary: { reference: summarize(rows.slice(0, seedCount)), individual: summarize(rows.slice(seedCount)) },
    rows,
  };
  const dir = new URL('../out/phase8/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL('ablation.json', dir), JSON.stringify(report,null,2) + '\n');
  console.log('Wrote prep/out/phase8/ablation.json');
}
