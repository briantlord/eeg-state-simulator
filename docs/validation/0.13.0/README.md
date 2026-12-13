# Phase 2 · Calibrating sleep spectra

**EEG State Simulator 0.13.0** · 13 December 2026

[Open the interactive comparison](Spectral-Comparison.html) to change cohort, epoch
selection, record length and sleep stage. The page is self-contained and works offline.

**Use HMC v3 for experimental spectral comparisons. Keep Reference for slow-wave scoring.**
The fit improved typical power estimates across the four simulated sleep stages. In N3,
it also removed too much high-amplitude activity. Reference remains the default.

## What changed

Pause the browser and change **Sleep spectrum**. The comparison keeps the seed and playhead
fixed in the clinical view and updates the continuous overview. Both wake states retain
the reference signal. The same choice is available to the exporter and batch CLI through
`--spectral-model hmc-v3` and to the Python generator through `spectral_model="hmc-v3"`.
The first switch during a long session can take time while controller history is replayed.

The [frozen coefficients](../../../prep/fixtures/spectral_model_v3.json) change the aperiodic
spectrum and continuous rhythm amplitudes. The calibrated gain, event schedule, injected
event amplitudes, respiratory and cardiac controllers, head model and observation noise stay
fixed. Controller signals and event lists were checked in paired runs. Both candidates use
the 0.12.0 calibration value of 3.4836158752441406 dB.

| Stage | Exponent | Slow / fast knee, Hz | Fast variance | Background multiplier | Rhythm multipliers |
| --- | ---: | ---: | ---: | ---: | --- |
| N1 | 2.5 | 0.7 / 8 | 25% | 1.15 | Theta ×0.35 |
| N2 | 2.5 | 0.7 / 8 | 15% | 1.45 | Theta ×0.50 |
| N3 | 3.4 | 1 / 8 | 30% | 0.70 | Delta ×0.35, theta ×0.50 |
| REM | 2.5 | 0.7 / 8 | 25% | 1.00 | Theta ×0.35, alpha ×0.35 |

These are multipliers of the reference amplitudes, including N3's existing background gain.
The generator stores the knee parameter as frequency raised to the exponent. The coefficients
estimate an output spectrum under the current projection. Several mechanistic explanations
can give a similar fit.

## Reserved-night results

The primary comparison used six matched 300 s simulations per stage. The human column uses
a median within each eligible person followed by a median across people. Simulated summaries
give each seed the same weight. Eligibility varies by stage after quality screening.

| Stage | People / epochs | Reference error | HMC v3 error | Reduction | 95% interval for change |
| --- | ---: | ---: | ---: | ---: | ---: |
| N1 | 5 / 315 | 0.662 | 0.310 | 53.1% | −0.471 to −0.240 |
| N2 | 5 / 474 | 0.488 | 0.123 | 74.8% | −0.397 to −0.104 |
| N3 | 5 / 472 | 0.627 | 0.078 | 87.5% | −0.610 to +0.280 |
| REM | 4 / 337 | 1.260 | 0.193 | 84.7% | −1.145 to −0.966 |

Error is the weighted mean of absolute natural-log ratios of median total, delta, theta,
alpha, sigma and beta powers. Total power has weight two. Each band has weight one.
Reductions compare this error with its reference value. They do not represent an overall
percentage of realism. Negative changes favor HMC v3. The 4,000-draw paired bootstrap
resamples people and seeds independently while keeping both models together. The intervals
condition on the locked coefficients. With four or five people they are imprecise, and
**the interval for N3 includes zero**.

| Typical measure | Reference | HMC v3 | Reserved human recordings |
| --- | ---: | ---: | ---: |
| N1 relative theta | 49.5% | 17.4% | 14.9% |
| N1 relative alpha | 11.9% | 7.3% | 14.8% |
| N2 relative theta | 39.9% | 16.1% | 14.3% |
| N3 total 0.5–30 Hz power | 977.7 µV² | 450.0 µV² | 476.3 µV² |
| N3 RMS | 33.6 µV | 22.9 µV | 23.8 µV |
| REM relative theta | 38.4% | 18.3% | 18.4% |
| REM relative alpha | 27.5% | 11.0% | 10.6% |

N1 alpha moves farther from the human estimate. The median absolute change in N3 delta
power between neighboring 2 s windows also moves farther away, from 2.45 to 2.71 dB
against 2.08 dB. Lower aggregate error can conceal these differences.

Across all four stages the aggregate error also declined with the quality screen removed,
in both header low-pass strata and on the shorter and longer records. The filter strata
contain only two or three reserved people each. The 90 and 600 s checks use two additional
seeds. See [reserve](holdout-report.json) and [development](development-report.json)
for absolute and relative powers, pooled estimates, 10th and 90th percentiles, RMS,
scaled MAD, four-lead power maps, peak diagnostics, log-power changes and individual comparisons.

## The N3 tradeoff

Under the same 30 s C3–A2 half-wave proxy, 26 of 60 reference N3 epochs qualified,
compared with **zero of 60 fitted epochs**. The fitted model also yielded zero of six
90 s test epochs and zero of 40 epochs from 600 s records. The corresponding reference
counts were one and 20. No N2 epochs qualified in either model.

A secondary check scored the same quality-screened development epochs directly on C3–M2.
The median across 18 people was 13.7% qualifying N3 epochs, with an interquartile range
of 1.9–29.5%. The project proxy differs from the method used to label those recordings.
The full N3 distribution needs work in both models. In N2, median Cz spindle F1 was 0.693
for both arms in the paired five-minute test, with 48 and 54 detections matched to the same
99 injections. These seeds and durations differ from the scientific regression suite.

The [event checks](events.json) were separate from coefficient selection. No coefficients
were changed after opening the reserved records. The next model should independently control
slow-wave amplitude, occurrence, duration and clustering. Fit these jointly with broadband
power on development data. Check an independent cohort before promoting a new default.

## How the comparison was built

1. We checked the SHA-256 hashes of the 19 development nights and later the five reserved
   recordings and scoring files against the [original archive](../0.11.0/README.md).
   The five reserved nights were evaluated in 0.11.0. They were excluded from this fit and
   opened only after the new coefficients were frozen. They are a previously used internal
   comparison set. A new external cohort is still needed.
2. The [human protocol](../../../prep/fixtures/spectral_cohort_v3.json) spreads up to 120
   complete epochs per stage across 12 equal clock-time bins. At least 20 epochs per
   person and stage are required. Screening uses native-signal flatness, large steps,
   excursions and eye and chin channels. The screen can remove genuine physiology.
   Across stages including wake, 7,008 of 9,723 sampled development epochs and 1,865
   of 2,783 reserved epochs remained eligible. [Counts by rule](sampling.json) overlap.
3. Both arms use F4–M1, C4–M1, O2–M1 and C3–M2, continuous 0.3–35 Hz filtering,
   4 s Welch windows, 50% overlap and v2 band integration. Alpha and sigma overlap.
   Human header filters were recorded separately. Simulations share the analysis filter,
   without a fitted device transfer function. RMS and 1.4826 × MAD are reported separately.
   The previous pooled estimate of N1 theta (6.2%) weighted high-power epochs more strongly.
   The new all-epoch and screened typical estimates on development data are 14.1% and 16.0%.
   The sampling rule also changed.
4. The [fit plan](../../../prep/fixtures/spectral_fit_v3.json) crossed background shapes
   and gains with state-specific rhythm multipliers. Four dedicated 180 s training seeds
   supplied the exact projected signal components. Component cross terms were retained and
   checked against direct Welch analysis. The fixed component includes events and observation
   effects. A separate ocular and electrode drift perturbation tests sensitivity to contamination.
   It is an exploratory perturbation and is excluded from the fitted signal.
5. Each of four folds held out whole people. The average selection used log-power error plus
   a squared log-amplitude penalty. All four folds improved in each stage without the penalty
   in evaluation. The [fit record](fit.json) retains the best recipe per shape, near alternatives,
   fixed-gain controls and stress-test scores. Four different N2 shapes were within 0.025
   of the best penalized loss. A repeated full search produced identical coefficient bytes.
6. After locking the recipe, 80 complete synthetic records went through the ordinary exporter
   and strict Python reader. Event schedules matched for every pair. Seeds and durations
   were disjoint from the fitting runs. The underlying recordings remain local.

## Reproduction

Use the [project setup](../../../README.md) and the protocol-listed HMC files in their
development and holdout directories. Run these commands from the repository root. The fit
writes a candidate to `prep/out/phase2` and leaves the frozen model in place.

```sh
python -m prep.reference.spectral_cohort
python -m prep.reference.spectral_fit --workers 4
python -c "from pathlib import Path; assert Path('prep/out/phase2/candidate.json').read_bytes() == Path('prep/fixtures/spectral_model_v3.json').read_bytes()"
python -m prep.reference.spectral_pairs --workers 4
python -m prep.reference.spectral_cohort --cohort holdout --frozen-model prep/fixtures/spectral_model_v3.json
python -m prep.reference.spectral_report --human prep/out/phase2/development.json --synthetic prep/out/phase2/paired.json --out prep/out/phase2/development-report.json
python -m prep.reference.spectral_report --human prep/out/phase2/holdout.json --synthetic prep/out/phase2/paired.json --out prep/out/phase2/holdout-report.json
python -m prep.reference.spectral_guardrails
python -m prep.runner --tier all --seeds 6
```

Windows verification used Node 25.5.0, Python 3.11.9 and Chrome with a separately managed
Vite server. All 146 Node, 128 Python and five browser tests passed. The production build,
calibration, registry, projection, literal, type and privacy checks passed. The [gate ledger](gates.json)
covers Reference. Ten checks passed and four positive arms remain descriptive. A 90 s
[reference comparison](reference-identity.json) gave identical hashes for the EEG, auxiliary
signals and events in all six states at seed 80001. A clean Linux run was outside this evaluation.

Data and attribution are described in [LICENSE-DATA](../../../LICENSE-DATA.md) and the
[Haaglanden Medisch Centrum sleep staging database, version 1.1](https://doi.org/10.13026/t79q-fr32).
The four recorded derivations cannot establish full-montage sleep covariance.
