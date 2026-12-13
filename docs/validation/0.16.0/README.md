# Phase 5 · Spatial covariance, slow waves and repeated nights

**EEG State Simulator 0.16.0 · 13 December 2026**

[Interactive comparison](Traveling-Comparison.html) · [Numerical estimates](comparison.json) · [Release checks](gates.json)

**Keep Reference as the default.** Traveling v6 moves two summary measures closer
to the human data, particularly the correlation of sigma power across channels.
It also makes the pattern of channel-by-channel voltage covariance less realistic.
For experiments that depend on that pattern, Regional v5 is the better of the two.
Neither model reproduces the observed overnight stability of frontal sigma power.

## Main results

The comparison used 52 human recordings from 34 people after exclusions. Six
ANPHY-Sleep nights provide scalp measurements, ten HMC nights provide a separate
spectral and waveform check, and 18 Sleep-EDF participants provide two nights each.
All three evaluations used new people after the model was frozen. The datasets
answer separate questions and have different derivations and scoring conventions.

| Measure | Human | Reference | Regional v5 | Traveling v6 |
| --- | ---: | ---: | ---: | ---: |
| Effective rank per epoch | 2.869 | 2.461 | 2.221 | 2.620 |
| Largest component | 53.4% | 60.8% | 65.6% | 60.2% |
| Delta log-power correlation | 0.524 | 0.518 | 0.638 | 0.610 |
| Sigma log-power correlation | 0.603 | 0.587 | 0.497 | 0.628 |
| 30–45 Hz log-power correlation | 0.232 | 0.466 | 0.220 | 0.176 |
| Nearby absolute voltage correlation | 0.599 | 0.667 | 0.666 | 0.536 |
| Distant absolute voltage correlation | 0.586 | 0.558 | 0.571 | 0.485 |
| Cz delta share | 3.90% | 2.67% | 2.30% | 2.83% |
| Fz delta share | 6.46% | 12.27% | 12.18% | 12.30% |
| Mean 19-lead power (µV²) | 278.1 | 503.5 | 256.6 | 265.0 |

The Phase 4 spatial summary error fell by **13.2%** and the Phase 5 weighted error
fell by **23.6%** versus v5. The two scores emphasize selected summaries. Their
improvement coexists with a **31.1% increase in sigma covariance error**. Temporal
cofluctuation of band power and signed spatial covariance of the voltage measure
different properties. A common sigma envelope can align the rise and fall of
power while the spatial distribution of the voltage remains wrong.

| Error, lower is closer | Reference | HMC v3 | HMC v4 | Regional v5 | Traveling v6 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Phase 4 spatial summaries | 0.237 | 0.335 | 0.335 | 0.265 | 0.230 |
| Phase 5 weighted score | 0.310 | 0.283 | 0.239 | 0.209 | 0.159 |
| Full covariance | 0.263 | 0.299 | 0.270 | 0.245 | 0.260 |
| Delta covariance | 0.269 | 0.325 | 0.288 | 0.254 | 0.263 |
| Sigma covariance | 0.227 | 0.234 | 0.234 | 0.235 | 0.309 |

Covariance error is the Frobenius distance between equal-weighted mean matrices,
including the diagonal. Each 30 s matrix is divided by its trace first. Full-band
matrices use centered 0.5–45 Hz voltage. Delta and sigma matrices use real cross-spectra
from fifteen 2 s Hann windows. The full and sigma distances increased after omitting
each person in turn. The v6 minus v5 changes and descriptive 95% intervals were
+0.0147 [0.0044, 0.0264] for the full matrix, +0.0090 [−0.0026, 0.0231] for delta,
and +0.0733 [0.0618, 0.0816] for sigma. The bootstrap resamples subjects and
matched recording seeds separately 4,000 times. Six people give limited precision.

The median sigma rank of the **recording-average** matrix rose from 5.02 to 7.05
against a human median of 3.60. This rank differs from the full-band **per-epoch**
rank in the first table. Off-diagonal entries account for 91% of the squared v6
sigma matrix discrepancy.

### Which mechanism mattered?

The [factorial comparison](controls.json) switches each mechanism on and off across
ten matched five-minute recording seeds. At native power, changing mode weights alone
increased effective rank from 2.22 to 2.60. Adding the common sigma gain alone
increased sigma log-power correlation from 0.497 to 0.655. The full model reached
0.628. At matched power, the spatial summary error was 0.265 for v5 and 0.230
for v6. Matching uses the [Phase 4 event-preserving correction](../0.15.0/README.md)
for this diagnostic only.

A follow-up [matrix analysis](matrices.json) isolated the regression. The sigma
matrix error was 0.2354 for v5 and 0.3088 with the spatial mode change alone.
The separate sigma envelope alone left it at 0.2353. Keeping v5 weights and
combining the envelope with delayed drives gave full and delta distances of
0.2421 and 0.2492, versus 0.2453 and 0.2544 for v5. The full control rerun
reproduced the original control file byte for byte. This analysis followed the
primary evaluation and did not alter the released recipe.

### Timing evidence

The [timing probe](../../../prep/reference/traveling_metrics.py) compares Fp1–F3 with
P3–O1 and Fp2–F4 with P4–O2. It uses the absolute real part of the normalized
0.5–1.25 Hz cross-spectrum over seven 4 s windows per side of each epoch. The
search spans ±187.5 ms. Both gradients need sufficient slow power. Peaks must
exceed the 95th percentile of 199 phase rotations and fall inside the search
bounds. The neutral interval is ±2 samples. The procedure recovered the direction
of synthetic ±80 ms waves at ±78.125 ms and returned zero for an inverted standing
wave. This is a descriptive screen with no correction for multiple tests.

| Timing measure | Human | Regional v5 | Traveling v6 |
| --- | ---: | ---: | ---: |
| Supported side-epochs | 14/120 | 77/200 | 18/200 |
| Recordings with at least one usable lag | 4/6 | 10/10 | 8/10 |
| Median within-record fraction retained | 10% | 35% | 10% |
| Median signed lag (ms) | −12.7 | 13.7 | 9.8 |
| Median absolute lag (ms) | 69.3 | 48.8 | 46.9 |

Positive lag means the posterior gradient follows the anterior gradient.
Conditional medians omit recordings without usable estimates. Adjacent epochs
and left/right measurements are dependent. The v6 retention rate is closer to
the human rate. The sparse estimates cannot establish a preferred propagation
direction, cortical path or speed. The generator's prescribed delay is known at
the source and is unreliable as a scalp-level label.

[ANPHY-Sleep measurements](scalp.json) · [Per-seed synthetic measurements](paired.json)

## Repeated nights

The [two-night plan](../../../prep/fixtures/repeat_nights_v1.json) covers 20 Sleep Cassette
pairs. Eighteen pairs had ten usable 30 s epochs of stage 3 or 4 on both nights.
SC410 lacked enough intervals on night one, SC420 on both nights. The primary sample
uses ten midpoint ranks across each night. A sensitivity analysis takes the middle
five minutes of the longest continuous deep-sleep block. Both retain the same people.
The two recorded derivations are Fpz–Cz and Pz–Oz. The simulated approximations use
the means of Fp1/Fp2 and O1/O2 for Fpz and Oz. Both pipelines measure power in
100 Hz epochs with 2 s Hann windows. Site, stage definitions and electrode positions
limit direct comparisons.

Twenty simulated participants each have two unique recording seeds. The v5, v6
and neutral v6 comparisons use exactly those same 40 realizations. Neutral v6
removes the participant gains to show how much apparent stability can arise by
chance. All correlations below are Spearman ranks across participants.

| Band and lead | Human, across night | Human, one block | Regional v5 | Traveling v6 | Neutral v6 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Frontal delta | 0.127 | 0.434 | 0.180 | 0.173 | −0.168 |
| Posterior delta | 0.342 | 0.507 | 0.496 | 0.511 | −0.256 |
| Frontal sigma | 0.711 | 0.695 | 0.102 | −0.054 | −0.053 |
| Posterior sigma | 0.507 | 0.375 | −0.051 | −0.113 | 0.006 |

**Sigma power does not show the same individual consistency in the simulator.**
The 95% participant bootstrap interval for human frontal sigma was 0.341 to 0.924.
The frontal delta estimate was much less stable across selection methods, with an
interval of −0.440 to 0.662 in the primary sample. These descriptive estimates
use 4,000 whole-pair resamples. The v5/v6 amplitude traits
were not refitted to these nights. Independent checks using the digital samples,
EDF calibration and NumPy spectra reproduced all eight measures across 740 selected
windows, including windows on nights whose pair was ineligible.

[Human observations](repeat-human.json) · [Simulated observations](repeat-synthetic.json)

## Slow waves and power

The [HMC reserve](reserve.json) uses SN046–055. All ten nights contributed, with 875
of 1,139 sampled N3 epochs passing the established quality screen. The screened set
contained 1,431 YASA slow waves. Central waves use C3–M2. Spectral summaries use
F4–M1, C4–M1, O2–M1 and C3–M2. Values are medians across people or simulation seeds.

| Measure | Human | Regional v5 | Traveling v6 |
| --- | ---: | ---: | ---: |
| Detected waves/min | 2.674 | 2.60 | 2.40 |
| Peak-to-peak amplitude (µV) | 99.1 | 104.6 | 102.0 |
| Duration (s) | 1.307 | 1.231 | 1.215 |
| Cluster fraction | 27.7% | 26.8% | 28.2% |
| Proxy qualification | 8.6% | 5.0% | 5.0% |
| Four-lead power (µV²) | 364.0 | 489.4 | 466.6 |

Four-lead spectral error fell from 0.243 to 0.204. Detector error increased from
0.042 to 0.108. Joint HMC error rose from 0.120 to 0.128, a change of +0.009 with
a paired 95% bootstrap interval of −0.060 to +0.052. Including all sampled epochs
reversed the small difference (0.183 versus 0.179). The seven 35 Hz and three
128 Hz low-pass nights also favored different variants. Acquisition settings and
participants differ together. There is no defensible overall HMC winner here.
The operational proxy and detector count different features of the generated
waveform. Scheduled event truth is unchanged.

## What the model does

Choose **N3 → Traveling v6** in the browser. Holding the participant seed fixed
preserves the v5 slow amplitude traits while the recording seed changes the realization.
Outside N3 the v5 and v6 waveforms match. The [export contract](../../Scoring-Contract.md)
explains the new `truth.travelingModel` field.

- **Covariance.** For each background and regional delta family, let E be the
  squared norm of a mode's signed common-average scalp weights. Redistribute
  expected energy in proportion to E raised to 1 − 0.75. Normalize the family
  to preserve its sum for independent unit drives. Actual voltage power can change
  because the drives have different envelopes and cross terms. The anatomical
  projection file stays fixed.
- **Sigma.** Filter the mixed background between 11 and 16 Hz with forward and
  reverse eighth-order sections. For that filtered component, switch from the
  regional broadband envelope to one common stochastic envelope of depth 0.64.
  Finite filter roll-off affects nearby frequencies. Injected spindles retain their
  v5 timings, shapes and amplitudes.
- **Traveling slow activity.** Two independent 0.5–1.25 Hz stochastic fields run
  in opposite directions with 75% forward and 25% reverse variance weights.
  The delay between neighboring source families is 10 samples at 256 Hz, giving
  78.125 ms end to end. A 45% shared component is mixed into the anterior delta
  mode, the second sensorimotor mode and the first posterior mode before regional
  gains and instantaneous projection. Source RMS is restored over the generated
  block. These are continuous carriers. No event onset moves.

The directional hypothesis draws on [Massimini et al., 2004](https://pubmed.ncbi.nlm.nih.gov/15295020/).
[Regional recordings by Nir et al., 2011](https://pubmed.ncbi.nlm.nih.gov/21482364/)
motivate keeping independent and shared components distinct. The delays, mixture
weights and sigma envelope are simulation choices. Neither paper establishes those
coefficients for this montage.

## Selection and safeguards

The [plan](../../../prep/fixtures/traveling_fit_v6.json) tested 36 combinations on four
new five-minute training seeds, using the three Phase 4 ANPHY development summaries
and original HMC development targets. The loss combines 45% prior spatial error,
15% absolute effective-rank difference divided by three, 10% absolute sigma
log-power correlation difference divided by 0.5, and 30% prior HMC joint error.
The rank and sigma terms deliberately give additional weight to those measures.
The full covariance matrices and lag estimates are separate diagnostics.

The lowest [development loss](fit.json) fell from 0.2665 to 0.1753. The same
combination won both the unrestricted search and the search requiring all three
mechanisms. All three parameters reached their grid maxima. This is a boundary
solution. A second isolated run reproduced both fit and candidate files byte for byte.

The [frozen recipe](../../../prep/fixtures/traveling_model_v6.json) has SHA-256
`f22fc5e0d961864581502cf558c024c060b5944d99a4bdc782f5f2c31a63ad7d`.
The evaluation used 50 matched CLI exports across five variants, 120 paired-night
exports and 80 matched factorial runs. All 20 v5/v6 endpoint hashes agreed between
the control driver and the CLI. No confirmation cohort informed the fit.

## Data checks and reproduction

The [ANPHY roster](../../../prep/fixtures/scalp_v6.json) excludes all previous IDs
through EPCTL14. EPCTL16 had 201 conflicting stage labels. EPCTL15, 17, 18, 19,
20 and 21 had 134, 158, 97, 133, 146 and 192 clean N3 epochs, respectively.
Ten midpoint ranks per person passed all 83 artifact flags. The protocol converts
1,000 Hz data to 256 Hz with ten seconds of context on both sides, applies the
common average and a zero-phase 0.5–45 Hz filter, then crops each epoch. All 60
windows with context and 18 spot checks agreed with a separate MNE read within
1.14 × 10⁻¹³ µV. The prepared samples agreed within 2.56 × 10⁻¹¹ µV.
Simulated records are filtered continuously before epoch division. Analyses
never bridge gaps between human epochs.

Windows checks passed for 172 Node, 256 Python and eight Chrome tests.
TypeScript, registry generation, numeric-literal checks, calibration, the production
build and all 94 projection entries passed. Ten Reference regression arms passed.
G1a, G1b, G3 and G5 positive arms remain descriptive. The [compatibility check](identity.json)
matched 26 earlier runs byte for byte across 21 channels, auxiliary signals, event
and injection metadata and R peaks. The comparison covers all six states in the
four previous models at 90 s plus two v5 participants in N3. Linux remains unverified.

### Verify the published results offline

Install the project dependencies. From the repository root, run the following with
the Python environment activated. The first command checks the archived inputs
and recomputes the numerical comparisons. The second refreshes the standalone
HTML from the same data.

```sh
python -m prep.reference.traveling_report --archive
python -m prep.reference.traveling_explorer
```

### Repeat from source data

The following PowerShell example uses the project Node environment and Python 3.11.
Allow at least 55 GB for the two external caches plus working space for simulations.
The HMC downloader uses a separate ignored project cache. Use new work directories
for independent replications. Stop on any command error. A different fit requires
a separate evaluation and must not replace the frozen model in place.

```powershell
python -m pip install -r requirements-anphy.txt
$scalp = Join-Path $env:TEMP "eegsim-anphy-v6"
$paired = Join-Path $env:TEMP "eegsim-sleep-edf-v6"
$lock = "f22fc5e0d961864581502cf558c024c060b5944d99a4bdc782f5f2c31a63ad7d"
python -m prep.reference.traveling_fit --workers 4
if ($LASTEXITCODE -ne 0) { throw "Fit failed" }
if ((Get-FileHash prep/out/phase5/candidate.json).Hash -ne $lock) { throw "Different fit" }
python -m prep.reference.traveling_fit --controls $lock --workers 4
python -m prep.reference.traveling_evaluate --model-sha256 $lock --workers 4
python -m prep.reference.traveling_reserve --workers 3
python -m prep.reference.traveling_reserve --evaluate --model-sha256 $lock
python -m prep.reference.fetch_repeat_nights --cache $paired --workers 3
python -m prep.reference.repeat_nights --cache $paired --model-sha256 $lock
python -m prep.reference.scalp_v6 --cache $scalp --fetch --workers 3
python -m prep.reference.scalp_v6 --cache $scalp --prepare --model-sha256 $lock
python -m prep.reference.traveling_evaluate --model-sha256 $lock --scalp-cache $scalp
python -m prep.reference.traveling_report
python -m prep.runner --tier all --seeds 6
```

Outputs go to `prep/out/phase5` and `prep/out/report`. These commands leave the
published measurements unchanged. The compatibility check needs an extracted,
trusted copy of 0.15.0 as specified in [identity.json](identity.json).
See [data attribution](../../../LICENSE-DATA.md) for ANPHY-Sleep, HMC and Sleep-EDF.
No human waveforms are included in the archive.

**Next modeling decision.** Use fresh development recordings to fit signed
covariance separately by band. Test retaining v5 background weights and limiting
redistribution to delta, with explicit penalties on the full and sigma matrices.
Estimate a stable participant sigma trait from paired development nights.
Reserve different participants for the next evaluation.
