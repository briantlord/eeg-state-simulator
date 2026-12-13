# Phase 8 · Measurement and data integrity

**EEG State Simulator 0.18.1 · 13 December 2026**

[Open the offline experiment](Slow-Wave-Comparison.html) · [Full numerical results](ablation.json) · [Release checks](gates.json) · [Compatibility](identity.json)

## What changed

The Pz spectrum now uses the same filter history when switching models. **Segment summary** can include samples ahead of the playhead. **Trace to playhead** ends at the current playhead and stays within the segment. The latter flags a preview when the filter lacks context. A zero-phase filter can use future samples even when its plotted interval ends at the playhead. Use causal filtering for a forward-only interpretation.

In the [browser replay](browser.json), N2 paused at 285 s after a causal high-pass edit to 0.020 Hz. Adaptive v7 → Individual v8 → Adaptive v7 showed the same 323.6–360 s supported segment in every case. Previously the middle choice reported 270–360 s. The regression also checks the alternate 270–285 s trace window and equal displayed spectra. The plot now uses fixed power units and responds to resizing.

The live scroll still generates consecutive segments. A 90 s generation and the first 90 s of a new five-minute generation can differ at the same seed. For a shorter view of the same data, crop the original export.

## Slow waves can contribute substantial infra-slow power

The released `so_rdsym` controls negative duration. The trough-to-peak interval spans half the period. The corrected registry explains the historical behavior. The opt-in `balanced-v1` experiment controls both durations independently. Here each target was 40% of the period. Four smooth arcs preserve nominal peak-to-peak amplitude and set the discrete signed area to zero over a complete source event. Across 3,074 events the largest rise-time error was 0.4 sample and absolute area stayed below 10⁻¹² µV·s. Record clipping can leave residual area.

The table shows 0.05–0.10 Hz results at Fz against the 19-channel scalp mean. Each row uses the same 24 seeds. Ratios are medians of isolated slow-wave power divided by isolated additive infra-slow power. The last column is the median paired difference in total EEG power, balanced minus released.

| N3 model | Released ratio | Balanced ratio | Seeds above 1×, released → balanced | Change in total power |
| --- | ---: | ---: | ---: | ---: |
| Reference | 2.92× | 0.54× | 24 → 1 | −3.692 µV² |
| Individual v8, participant 78501 | 3.61× | 0.55× | 24 → 3 | −5.921 µV² |

**Interpretation.** Morphology alone materially changes this endpoint. The ratios do not describe shares of total power. In the same band at Cz, the median paired change was only −0.166 µV² for Reference. Zero integrated area suppresses the DC component of a complete wave. Finite-frequency power remains. This trial also changes curvature and the relative sizes of the lobes, so the difference cannot be attributed to signed area alone. Neither shape has been validated here against human recordings. Reference stays the scoring baseline.

### How the experiment was controlled

The [paired analysis](../../../prep/reference/phase8_ablation.mts) used 512 s at 256 Hz per record, seeds 1–24 and both models. Matched gain-on and gain-off simulations shared ECG, respiratory waveforms, R peaks and event schedules. We independently reconstructed the projected additive voltage, leaving the original background variance budget intact. The balanced replacement retained onsets, lengths, nominal amplitude, delays, projection and all other events.

We crossed three switches for each shape. S adds the slow-oscillation voltage, A adds the infra-slow voltage and M adds the voltage difference between gain-on and gain-off runs. The residual includes all other events. The eight combinations per shape were analyzed at Fz, Cz and Pz using scalp average and linked mastoids. One mean-removed Hann periodogram per recording integrates bins in [0.008, 0.05) and [0.05, 0.10) Hz.

The JSON includes isolated powers, total powers, conditional differences and pairwise interactions. For example, the S × A interaction is P(S+A) − P(S) − P(A) + P(residual) with the residual included in every cell. For Reference at Fz the median was −0.244 µV² in the upper band with the released shape. All-on reconstructions matched the original band powers to within 10⁻⁹ µV². Three-way residuals stayed below that tolerance, as expected for a quadratic measure of a linear sum.

### Using the candidate

The research generator additionally adjusts respiratory trough and spindle timing to the sampled extrema. This differs from the fixed-schedule replacement above. Use the option with N3 only. The browser and release exporter retain the established waveform.

```ts
import { composeState } from './src/core/generators/compose.ts';
import { releasedOptions } from './src/core/release.ts';
import { scalarValue } from './src/core/registry.ts';

const fs = scalarValue('fs');
const trial = composeState(1, 'n3', 512 * fs, fs, releasedOptions({
  slowWaveShape: {
    version: 'balanced-v1',
    riseFraction: scalarValue('so_balanced_rise_fraction'),
    negativeFraction: scalarValue('so_balanced_negative_fraction'),
    signedAreaUvS: 0,
  },
}));
```

## Integrity and reproduction

- Every new standalone and batch record has a SHA-256 inventory in `checksums.json`. It covers the manifest, events, physiology, sidecars, signals and any CSV. The batch completion receipt also covers that inventory. These hashes detect changes relative to the stored inventory. They cannot authenticate a party who controls both the data and receipts.
- Python verifies the bytes it decodes and rechecks lazy reads. The TypeScript coupling estimator copies samples from the buffers it verifies. Both check adjacent R peaks against the forward RR schedule and the final interval against record length and average rate. Older standalone records without receipts can establish identity only at initial load. Resume older batches with their original release and recipe.
- Welch, exponent fitting and tilt now reject invalid dimensions and nonfinite or unsafe settings. The tests cover zero-step loops and insufficient spectral support.
- Jobs use private working directories and archive separate reports under `runs/<job-id>/`. An explicit `--work` retains that job's files. The printed job path is authoritative. A previous root report may remain when it belongs to another workflow.
- PASS requires complete coverage of the 14 scheduled arms, correct seed sets, at least six requested seeds and the strict ledger. Four positive arms remain descriptive. A successful subset is PARTIAL. [G2 with one seed](incomplete.json) now exits nonzero as INCOMPLETE because distinct-seed behavior cannot be checked.

### Verification

Windows with Node 25.5.0, Python 3.11.9 and Chrome 159. The registry, 94 projection entries, calibration, numeric literal checks, typecheck, production build, 198 Node tests, 362 Python tests and 13 Chrome tests passed. Ten validation arms passed and four recorded measurements. The calibration stayed at 3.4836158752441406 dB with 20.3385% occupancy. Fifty paired cases matched 0.18.0 byte for byte, including all seven choices in six states plus eight N3 participant settings. All 42 older archive hashes and their truth digests also matched.

An independent Windows source checkout used the installed dependencies and reproduced the Phase 7 comparison, the Phase 8 experiment and every per-seed metric in both full validation runs. No new human recordings were acquired. Linux CI and a fresh download of the anatomical model were outside this run.

Run from the project root with project dependencies available. Substitute a trusted extracted 0.18.0 source tree for the last argument of the compatibility command. The experiment writes to `prep/out/phase8`. The viewer check compares the archived experiment and HTML.

```powershell
$env:EEGSIM_BROWSER_CHANNEL = "chrome"
npm run verify
node --experimental-strip-types --no-warnings prep/reference/legacy_identity_phase8.mts PATH_TO_0.18.0
node --experimental-strip-types --no-warnings prep/reference/phase8_ablation.mts
python -m prep.reference.phase8_view --check
python -m prep.reference.individual_report --archive
$env:EEG_AUDIT_BROWSER = "chrome"
node docs/review-2026-12-13/browser-audit.mjs --assert-matched
```
