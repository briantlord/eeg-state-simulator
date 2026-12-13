# Phase 4 · Regional N3 and individual variation

**EEG State Simulator 0.15.0 · 13 December 2026**

[Open the interactive comparison](Regional-Comparison.html) · [Scoring results](comparison.json) · [Frozen model](../../../prep/fixtures/regional_model_v5.json)

**Use Regional v5 to study spatial variation or to repeat recordings from the same simulated participant.**
It reduced spatial error by 27.3% relative to HMC v4 on three new ANPHY-Sleep nights.
Reference retained a slight advantage on spatial error alone. On ten separate HMC nights,
v4 came closer to the median slow-wave rate. Keep Reference as the default.

## What improved and what regressed

Each error is a weighted discrepancy from human measurements. Lower is closer. The
spatial and HMC comparisons use distinct people, electrode derivations and metrics.

| Model | Spatial error | HMC joint error | 55% spatial + 45% HMC |
| --- | ---: | ---: | ---: |
| Reference | **0.282** | 0.384 | 0.328 |
| HMC v3 | 0.388 | 0.373 | 0.381 |
| HMC v4 | 0.409 | **0.145** | 0.290 |
| Regional v5 | 0.298 | 0.153 | **0.233** |

The combined score fell by 19.8% relative to v4 under the prespecified weights.
This ranking depends on the weights. It provides no general acceptance threshold.
The primary comparison used neutral participant gains. Results for varying participants
appear separately below.

### Scalp activity

The human data are three confirmation nights, ten clean N3 epochs each. Each simulator
column represents eight five-minute runs with the same recording seeds across models.
Values are medians across people or seeds after taking a median within each recording.

| Measure | Human | Reference | HMC v3 | HMC v4 | Regional v5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Effective spatial rank | 3.215 | 2.317 | 2.003 | 1.922 | 2.274 |
| Variance of largest component | 49.0% | 62.3% | 69.2% | 70.5% | 64.1% |
| Nearby absolute voltage correlation | 0.561 | 0.696 | 0.724 | 0.716 | 0.674 |
| Distant absolute voltage correlation | 0.536 | 0.571 | 0.604 | 0.622 | 0.585 |
| Delta log-power correlation | 0.488 | 0.496 | 0.679 | 0.750 | 0.651 |
| Sigma log-power correlation | 0.596 | 0.533 | 0.551 | 0.554 | 0.452 |
| 30–45 Hz log-power correlation | 0.232 | 0.489 | 0.425 | 0.427 | 0.233 |
| Fz share of delta power | 8.03% | 12.66% | 13.82% | 12.25% | 10.67% |
| Mean 19-lead power, 0.5–30 Hz (µV²) | 335.8 | 535.7 | 261.4 | 311.9 | 284.9 |

Regional v5 reduces the dominance of one spatial component, yet its effective rank
remains about 29% below the human median. Across 19 electrodes the mean absolute delta
share error decreased from 1.90 to 1.65 percentage points. At Cz the model still assigns
roughly 2.1% of delta power versus 5.4% observed. The near match at 30–45 Hz accompanies
a sizeable **regression in sigma**. Median delta imaginary coherency fell from 0.084
to 0.079 versus 0.105 observed. These sensor statistics cannot establish cortical connectivity.

Omitting each confirmation participant in turn gave v5 spatial errors of 0.323, 0.316
and 0.273 against v4 values of 0.433, 0.426 and 0.384. The direction is consistent
across those checks. Three participants still give little information about population
variation. The [per-person data](confirmation.json) include all selected times and screening counts.

### What drove the spatial change

The [controlled comparison](ablation.json) holds the v4 event waveforms fixed and matches
whole-record mean square after 19-channel common-average referencing and 0.5–45 Hz filtering.
The two single-change rows start independently from v4. Later rows accumulate changes.

| Change | Delta log-power correlation at matched power | Matched spatial error | As-generated spatial error |
| --- | ---: | ---: | ---: |
| HMC v4 baseline | 0.750 | 0.409 | 0.409 |
| Regional slow envelopes alone | 0.678 | 0.361 | 0.355 |
| Delta redistribution alone | 0.745 | 0.370 | 0.371 |
| Both | 0.659 | 0.321 | 0.319 |
| Add regional broadband gains | 0.636 | 0.278 | 0.276 |
| Apply the frozen 0.90 slow amplitude scale | 0.641 | 0.281 | 0.298 |

The timing change accounts for most of the improvement in delta cofluctuation.
Projection changes improved the broader spatial score. The last amplitude adjustment
**worsened spatial agreement on confirmation**. It was chosen on the development
objective and remains frozen. Choosing the penultimate row now would reuse confirmation
data for tuning.

For each seed let X be a candidate recording, E the isolated event voltage obtained by
subtracting the event-suppressed run, and P the mean square of the matched v4 recording.
Solve `mean((E + g × (X − E))²) = P` for the positive gain g. This keeps event cross terms
and changes only the rest of the mixture. The diagnostic uses the entire filtered record.
The released generator never performs this scalp-power correction. Its 0.5–30 Hz power
can differ even at matched 0.5–45 Hz mean square.

### Slow-wave and spectral checks

The [HMC reserve](reserve.json) includes all ten specified nights, SN036–045. Quality
screening retained 1,150 of 1,200 sampled epochs. The four derivations are F4–M1,
C4–M1, O2–M1 and C3–M2. Slow waves and the half-wave proxy are measured on C3–M2.

| Measure | Human | Reference | HMC v3 | HMC v4 | Regional v5 |
| --- | ---: | ---: | ---: | ---: | ---: |
| YASA detections per minute | 3.625 | 6.90 | 1.70 | 3.80 | 4.40 |
| Peak-to-peak amplitude (µV) | 102.5 | 98.1 | 107.2 | 110.2 | 113.4 |
| Duration (s) | 1.240 | 1.263 | 1.410 | 1.256 | 1.221 |
| Cluster fraction | 40.6% | 33.2% | 0.0% | 31.4% | 39.0% |
| Proxy qualification | 17.6% | 40.0% | 0.0% | 20.0% | 25.0% |
| Four-lead power (µV²) | 514.6 | 1019.0 | 495.0 | 530.1 | 500.8 |

The detected rate rose even though the v4 event schedule stayed fixed. The continuous
background contributes to threshold crossings. Per-recording proxy medians differ from
pooled counts of 295/1,150 human epochs, 15/80 v4 and 17/80 v5. The detectors measure
different aspects of the waveform. Neither defines ground truth for sleep staging.

For v5 minus v4, spectral error changed by −0.011, detector error by −0.010 and proxy
error by +0.043. The joint change was **+0.008** with a descriptive 95% percentile
interval of **−0.062 to +0.066**. We resampled people and paired recording seeds
independently 4,000 times with seed 75931, conditional on the frozen fit. All draws
contributed. Including all 1,200 epochs gave joint errors of 0.138 for v4 and 0.145 for v5.

The five 35 Hz low-pass nights had median power 372.2 µV² and 2.19 waves/min.
The five 128 Hz nights had 672.5 µV² and 5.58 waves/min. V4 was closer on joint error
in the first group and v5 in the second. Acquisition setting and participant are
confounded. These groups cannot estimate a causal filter effect.

## Participant variation

In the app choose N3 and Regional v5. Set **Participant seed** to 75401, then change
**Recording seed** to draw another recording. A blank participant field gives all
traits a value of one. Zero is a valid participant. The exporter and [batch generator](../../Batch-Generation.md)
accept the same setting. The [scoring contract](../../Scoring-Contract.md) explains how
to read the recipe and realized traits.

The [paired measurements](paired.json) cover 32 prototype recordings and 24 repeat
recordings. The latter cross participant seeds 75401–75408 with recording seeds
75501–75503. We summarize each participant by the median of three recordings, then
take the IQR across those eight medians. Within-person spread is the median of eight
within-person IQRs. The rank statistic is the median Spearman correlation over the
three pairs of recording seeds.

| Measure | Between-person IQR | Within-person IQR | Rank correlation |
| --- | ---: | ---: | ---: |
| Detected waves/min | 2.10 | 0.45 | 0.982 |
| Four-lead power (µV²) | 123.93 | 74.71 | 0.976 |
| Delta log-power correlation | 0.059 | 0.016 | 0.905 |

These are repeatable **synthetic** differences. The same realization seeds are
shared across profiles. Each human participant contributed one night, so the data
cannot separate stable traits from session, site or equipment effects. The prototype
scores above do not validate the full distribution of simulated participants.

## How the model was built

1. **Choose the measurement before fitting.** The [ANPHY protocol](../../../prep/fixtures/regional_human_v1.json)
   excludes the Phase 3 pilot. Five subsequent recordings failed timing, scoring or
   artifact-mask alignment. The first three eligible nights, EPCTL04/07/09, provided
   [development measurements](development.json). We reserved EPCTL12/13/14 for
   confirmation. The respective counts of clean eligible epochs were 95, 176, 101
   and 158, 148, 192. Every selected epoch had all 83 mask entries marked clean.
2. **Align measurements.** Take ten midpoint ranks across eligible epochs per night.
   Resample 1,000 Hz human windows with ten seconds of context on each side to 256 Hz.
   Use the 19 shared electrodes, common-average reference and zero-phase 0.5–45 Hz
   filtering before cropping. Process each simulated recording continuously before
   splitting it. The independent MNE read agreed across all 3,000 seconds of selected
   human windows including context, plus 90 seconds of spot checks, to within
   1.2 × 10⁻¹³ µV. All 69 original spatial descriptors matched the pilot method.
3. **Fit without seeing confirmation measurements.** The [fixed plan](../../../prep/fixtures/regional_fit_v5.json)
   uses four 300 s recording seeds, 75101–75104. Screen 45 combinations at matched
   power. First choose among five slow-envelope shares at v4 projection, then among
   nine projections at that share. Finally compare six broadband and amplitude
   settings at native power. The [fit](fit.json) reduced the development objective
   from 0.2452 to 0.2097. A second run reproduced the candidate and fit files byte
   for byte. Several choices hit grid boundaries, so the search establishes a
   preferred tested setting only.
4. **Weight the errors.** For spatial error divide absolute discrepancies by the
   scales in the plan. Delta log-power correlation and the mean delta share error
   each carry weight three, effective rank two, and other terms one. Delta and
   sigma map errors use a scale of 0.05. The [HMC objective](../../../prep/fixtures/n3_fit_v4.json)
   combines 35% spectral, 35% proxy and 30% detector error. Development targets come
   from the original HMC development subset. Final weights are 55% spatial and 45% HMC.
5. **Freeze and evaluate.** Use recording seeds 75201–75208 and the two new human
   confirmation cohorts. All 16 released v4/v5 prototype waveform hashes matched the
   corresponding endpoints in the separate six-step control experiment. The
   [ten-night HMC protocol](../../../prep/fixtures/regional_reserve_v1.json) retains
   the earlier selection, quality and measurement rules. Keep both new confirmation
   sets out of subsequent fitting.

### What the coefficients mean

The [regional generator](../../../src/core/generators/regionalModel.ts) reuses three
signed cortical patch families. Their anterior, central and posterior weights represent
30%, 30% and 40% of the expected continuous delta variance summed across scalp electrodes
under independent unit-variance drives. The fractions describe a source model. The
observed shares depend on mixing, cross terms and the chosen reference. The anatomical
lead field, additive infra-slow sources and v4 scheduled events remain unchanged.

Each region has an independent slow log-envelope in the selected fit. Background
source modes follow the template with the largest normalized squared overlap.
The broadband log-envelope mixes common and regional draws with mixing weight 0.75
on the regional variance. This gain acts on the mixed background at each electrode,
assigned to the template with the largest normalized loading. It is a sensor-level
approximation. The high-frequency match cannot establish a cortical mechanism.
Source mixing and shared physiology still couple channels. Each slow drive is normalized
to its original modulated energy over the record, then scaled by 0.90 and the participant
multipliers. No per-epoch correction uses a detector threshold. Duration is part of
reproduction because normalization uses the entire generated block.

Global log-amplitude spread is 0.29597060. It uses the log RMS variance of 18 HMC
development participants after subtracting the estimated contribution of four realization
seeds. The regional spread of 0.11933536 uses centered log amplitudes inferred from
delta shares across the three anterior-to-posterior electrode groups, with shrinkage
toward 0.15 using two pseudo-observations. For each named random stream, transform a
standard normal draw z to `2 × tanh(z / 2)`, multiply by the corresponding spread and
exponentiate. Center the three regional log offsets before exponentiation so that the
regional multipliers have product one. The same participant seed reproduces those
multipliers across recordings. It does not change the template anatomy.

## Verification and reproduction

Windows checks passed for 162 Node, 221 Python and seven Chrome tests. Calibration,
registry, literal checks, TypeScript, the production build and 94 projection entries
passed. [Reference gates](gates.json) show ten passing arms and four descriptive arms
(G1a, G1b, G3, G5). These gates concern the baseline. [Version comparison](reference-identity.json)
records identical EEG, ECG, respiration and event hashes across 0.14.0 and 0.15.0 for
the three prior models, all six states, seed 80001, 90 s. Linux remains unverified.

From the repository root with the project dependencies installed, check the archive
and regenerate the standalone HTML from saved measurements without any human recordings.

```sh
python -m prep.reference.regional_report --archive
python -m prep.reference.regional_explorer
```

For a full rerun use Python 3.11 with the [optional ANPHY dependencies](../../../requirements-anphy.txt),
the project Node environment and an external cache with room for about 46 GB of
ANPHY archives and extracted recordings, plus temporary working space. The HMC cache
is separate. This example uses PowerShell. The candidate comparison stops on drift
before either confirmation set is evaluated.

```powershell
python -m pip install -r requirements-anphy.txt
$cache = Join-Path $env:TEMP "eegsim-anphy-v2"
$lock = "aba745d0a3052eb65614817ed44b137ad3fe1aa557b2fc3a2414593ebca27acb"
python -m prep.reference.fetch_anphy_v2 --cohort development --workers 3 --cache $cache
python -m prep.reference.regional_human --cache $cache --cohort development
python -m prep.reference.regional_fit --workers 4
if ($LASTEXITCODE -ne 0) { throw "Fit failed" }
if ((Get-FileHash prep/out/phase4/candidate.json).Hash -ne $lock) { throw "Different fit" }
python -m prep.reference.regional_evaluate --model-sha256 $lock --workers 4
python -m prep.reference.regional_fit --ablation $lock --workers 4
python -m prep.reference.regional_reserve --workers 2
python -m prep.reference.regional_reserve --evaluate --model-sha256 $lock
python -m prep.reference.fetch_anphy_v2 --cohort confirmation --workers 3 --cache $cache
python -m prep.reference.regional_human --cache $cache --cohort confirmation --model-sha256 $lock
python -m prep.reference.regional_report
python -m prep.runner --tier all --seeds 6
```

The rerun writes numerical results to `prep/out/phase4` and regression results to
`prep/out/report`. The offline commands read the published archive. Raw recordings
are excluded. See [data attribution](../../../LICENSE-DATA.md) for the
[ANPHY-Sleep data](https://doi.org/10.17605/OSF.IO/R26FH) and
[HMC v1.1](https://doi.org/10.13026/t79q-fr32).

**Next experiment.** Test sigma-specific modulation and stronger central delta sources
on new development recordings while tracking slow-wave incidence. Repeated nights
with matched acquisition settings are needed to assess the participant model.
