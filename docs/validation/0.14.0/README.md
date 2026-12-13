# N3 slow waves and spatial validation

**EEG State Simulator 0.14.0 · 13 December 2026 · Phase 3**

[Explore the measurements offline](N3-Comparison.html) · [Model parameters](../../../prep/fixtures/n3_model_v4.json) · [Paired estimates](comparison.json) · [Spatial pilot](spatial.json)

**Keep Reference as the default.** Choose HMC v4 to study how variable slow-wave amplitudes
and trains affect an analysis. Choose HMC v3 for the closer overall match to spectral power
in the primary comparison. Reference remains the reproducible baseline for the original scoring
exercise. None of these models has been validated for clinical staging.

In the primary evaluation, HMC v4 brought the typical slow-wave rate, occupancy, duration and
slope closer to the estimates from eight new human recordings. Its total power was still 39%
above the human median. It produced too many closely spaced waves and too little variation in
slow-wave rates across seeds. A match at the median conceals important differences.

## Run the model

Pause the browser in N3 and use **Sleep spectrum** to switch between Reference, HMC v3 and
HMC v4. The scrolling view keeps the same seed and playhead. The continuous view generates
a separate record. Both HMC options use the same N1, N2 and REM signals. Wake is unchanged.

```sh
npm run export -- --seed 73201 --state n3 --epochs 20 --spectral-model hmc-v4 --out prep/out/v4_n3_73201
```

Batch generation accepts the same flag. In Python use `spectral_model="hmc-v4"` in
`prep.epochio.generate`. Match seed, duration and profile. Preserve all versions of a seed
within one train or test partition. A new event schedule means the individual slow waves
and spindle associations cannot be matched across versions by ID.

## What the new nights showed

The [reserve protocol](../../../prep/fixtures/n3_reserve_v1.json) specified ten consecutive
HMC participants outside the development sample and the five previously assessed nights.
All ten signal and scoring file pairs passed checksum verification. SN032 and SN033 had no
scored N3. Neither was replaced. The other eight contributed 868 sampled epochs, 762 after
quality screening. The primary synthetic comparison used eight matched seeds per model,
each with 20 consecutive 30-second epochs. The table gives each participant or seed one vote.

| Measure | Human | Reference | HMC v3 | HMC v4 |
| --- | ---: | ---: | ---: | ---: |
| Detected waves per minute | 3.39 | 5.80 | 1.55 | 3.50 |
| Epochs with no detections | 23.1% | 2.5% | 42.5% | 30.0% |
| Peak-to-peak amplitude, µV | 102.3 | 98.6 | 102.5 | 108.5 |
| 90th percentile of amplitude, µV | 146.4 | 132.3 | 138.6 | 144.7 |
| Duration, s | 1.328 | 1.286 | 1.463 | 1.314 |
| Slope, µV/s | 208.8 | 201.8 | 186.3 | 207.8 |
| Waves with a neighbor within 2 s | 26.2% | 27.3% | 0.0% | 35.7% |
| Count variance / mean | 1.53 | 0.69 | 0.88 | 1.56 |
| Median half-wave occupancy | 9.1% | 18.0% | 3.7% | 8.7% |
| Epochs meeting the proxy, median per unit | 13.3% | 37.5% | 0.0% | 15.0% |
| Epochs meeting the proxy, pooled count | 212/762 | 62/160 | 0/160 | 28/160 |
| Total power, 0.5–30 Hz, µV² | 382.8 | 925.5 | 470.4 | 533.0 |
| Delta power, µV² | 320.9 | 815.4 | 402.9 | 469.2 |
| Relative delta | 85.4% | 87.1% | 85.9% | 88.3% |
| Absolute delta change over adjacent 2 s windows, dB | 2.21 | 2.34 | 2.83 | 2.04 |

The middle 50% of human rates spanned **2.18–4.84 waves/min**. The corresponding v4 seed
range was **3.28–3.73**. A seed varies stochastic draws under one template. It does not
represent an independently modeled person. The human pooled proxy fraction, 27.8%, gives
more weight to people with more epochs. The median across people, 13.3%, is the intended
target. Pooling changes the apparent size and direction of the difference from v4.

The [measurements](../../../prep/fixtures/n3_observed_v1.json) use unfiltered C3-M2
or generated C3-A2 for both wave analyses. Each 30-second epoch is processed independently.
YASA 0.7.0 filters at 0.3–1.5 Hz and enforces phase duration and amplitude limits including
75–350 µV peak-to-peak. Those limits truncate the amplitude distribution. Intervals and
clusters stop at epoch edges. The separate G5 proxy checks whether qualifying half-waves
occupy at least 20% of an epoch. Zero qualifying epochs can coexist with many detected waves.
The spectral pipeline filters the continuous record and averages power over the four
matched derivations used in [Phase 2](../0.13.0/README.md).

## Error and uncertainty

| Lower is closer | Reference | HMC v3 | HMC v4 | V4 minus v3, 95% bootstrap interval |
| --- | ---: | ---: | ---: | ---: |
| Spectral error | 0.728 | 0.201 | 0.266 | −0.107 to +0.131 |
| Half-wave and waveform error | 0.472 | 0.393 | 0.077 | −0.447 to +0.159 |
| Detector error | 0.194 | 0.464 | 0.105 | −0.545 to +0.012 |
| Combined error | 0.478 | 0.347 | 0.152 | −0.331 to +0.075 |

V4's combined error fell by 0.195 against v3. Leaving out each person in turn gave changes
from −0.238 to −0.055. The wider bootstrap interval includes zero. These descriptive
intervals use 4,000 percentile draws, resampling people and matched seeds independently
while retaining the three arms together. They condition on this fit. A larger independent
sample is needed to establish how reliably the difference generalizes.

| Sensitivity analysis | People | Reference | HMC v3 | HMC v4 |
| --- | ---: | ---: | ---: | ---: |
| All sampled epochs, 600 s | 8 | 0.475 | 0.352 | 0.148 |
| Screened, 300 s, six seeds | 8 | 0.503 | 0.304 | 0.172 |
| Screened, 90 s, four seeds | 8 | 0.505 | 0.339 | 0.201 |
| Screened, 35 Hz header low-pass, 600 s | 4 | 0.218 | 0.606 | 0.302 |
| Screened, 128 Hz header low-pass, 600 s | 4 | 0.679 | 0.298 | 0.335 |

The model with the lowest combined error changes across the recording-filter groups.
The participants differ too, so these results cannot isolate a filter effect. Duration
comparisons also use different seeds. The six 300 s seeds repeat the Phase 2 evaluation
for direct comparison. The 600 s and 90 s seed sets are new. In the matched five-minute runs, v4 restored 9/60
qualifying epochs versus 0/60 in v3 and 26/60 in Reference. See the [reserve](reserve.json),
[54 exports](paired.json) and [uncertainty analysis](comparison.json).

## Independent 19-electrode pilot

The three nights contributed 181, 156 and 126 eligible N3 epochs. Ten per person were
sampled. **V4 improves the distribution of shared variance relative to v3, but delta
power still changes too uniformly across the scalp.** The six v4 seed estimates for
delta log-power correlation ranged from 0.534 to 0.776. The three individual human
estimates ranged from 0.396 to 0.498. The small pilot can expose a mismatch, but cannot
establish population limits or identify its cause.

| Median descriptor | Human | Reference | HMC v3 | HMC v4 |
| --- | ---: | ---: | ---: | ---: |
| Effective spatial rank | 2.87 | 2.44 | 1.97 | 2.35 |
| Variance in largest component | 54.1% | 61.1% | 69.9% | 62.6% |
| Absolute voltage correlation, near | 0.628 | 0.687 | 0.745 | 0.685 |
| Absolute voltage correlation, far | 0.563 | 0.572 | 0.629 | 0.569 |
| Delta log-power correlation | 0.407 | 0.464 | 0.654 | 0.692 |
| Sigma log-power correlation | 0.523 | 0.565 | 0.584 | 0.574 |
| 30–45 Hz log-power correlation | 0.222 | 0.463 | 0.393 | 0.407 |
| Absolute imaginary coherency, delta | 0.090 | 0.075 | 0.083 | 0.085 |
| Absolute imaginary coherency, sigma | 0.071 | 0.052 | 0.050 | 0.048 |
| Share of delta power at Fz | 5.8% | 11.5% | 12.9% | 11.8% |

All three models concentrate too much delta power at Fz in this sample. V4's mean
absolute discrepancy across the 19 electrode shares was 2.08 percentage points for
delta and 1.52 for sigma. Common reference, source mixing and acquisition can affect
all these measures. The correlations do not identify neural connectivity.

**Next experiment.** On separate development nights, compare one shared slow gain
with partially independent regional gains at matched total power. Keep event schedules
and projection weights fixed in that experiment. Then test the spatial weights separately.
Score both waveform and spatial errors on untouched participants before changing the default.

The [pilot protocol](../../../prep/fixtures/spatial_v1.json) selects the first three public
ANPHY-Sleep nights in order. Scoring text and the accompanying stage vector must agree.
All 83 artifact-mask entries must be clean. Ten midpoint ranks from the eligible N3 epochs
sample each night without inspecting signal values. The 1,000 Hz inputs use 10 s of real
context per side for resampling and filtering. Both arms use the same 19 directly recorded
scalp positions, 256 Hz analysis rate, common average reference and 0.5–45 Hz filtering.
Synthetic runs use all ten epochs of a continuous 300 s record, including the two endpoints.
Six paired seeds per model are separate from the fitting and four-derivation evaluation seeds.
MNE and the pilot reader agreed on all 19 channels in three five-second intervals from
each recording. The EDF timing checks found no drift in the 1,500 selected seconds including context.

Effective rank is the participation ratio of the covariance eigenvalues. Average referencing
limits it to 18. Near and far bins use distances on the schematic montage. Cofluctuation
uses log band power across 15 nonoverlapping two-second windows per epoch. The maps show
each electrode's fraction of band power. Medians of individual fractions need not sum to
one. The [human](spatial-human.json) and [synthetic](spatial-synthetic.json) measurements
support [recalculation](spatial.json) without redistributing recordings.

## How the model was selected

The [development file](observed.json) contains measurements from 1,735 screened N3
epochs across 18 of the original 19 HMC nights. SN018 fell below the 20-epoch minimum.
There were 2,761 YASA detections. One eligible participant had none. Counts and occupancy
include this person, while event morphology is defined for 17 people.

The [search plan](../../../prep/fixtures/n3_fit_v4.json) used four 300 s training seeds.
Each of 2,160 settings was scored on the same seeds. Exact linear combinations retained
the power cross terms. Direct resynthesis at a test point agreed within 1.2 × 10⁻¹³ µV.
The initial ranking weighted spectral and proxy error equally. The best setting for each
envelope and period pair was retained, then the next best settings filled 32 slots.
The [final ranking](fit.json) used 35% spectral, 35% proxy and 30% detector error.

Spectral error is a weighted mean absolute natural-log ratio with weight two for total
power and one for each band. Each other error is the mean absolute discrepancy divided
by fixed feature-specific scales. An undefined aggregate feature adds one unit before
averaging. These weights encode a modeling preference. They supply no acceptance threshold.
The winner scored 0.1020 versus 0.1067 for the runner-up. Several parameters reached
grid boundaries. Treat the selected setting as one useful candidate.

The frozen v4 recipe uses six proposed events per minute, 1.25 times source amplitude,
0.9 times period and a 45% follower probability when timing permits. The shared slow
background and continuous delta have a smooth random log-amplitude envelope with depth
one and 24 s knot spacing. The continuous delta multiplier relative to v3 is one.
The fast background stays unchanged. No epoch is rescaled to meet a target.

The [schedule audit](schedule.json) reproduced all 18 v4 signal hashes. Of 680 injected
waves, 391 were directly respiratory-timed and 289 inherited train timing. Their mean
respiratory phases were −0.111 and +1.683 radians respectively. The combined mean was
+0.476 radians. This changes the aggregate phase relationship despite the same respiratory
controller. There were 174 scheduled waves at or above 1 Hz and 249 above 200 µV nominal
peak-to-peak. The transformed source ranges are about 0.667–1.111 Hz and 125–250 µV.
These source amplitudes precede projection and mixing. See the [scoring contract](../../Scoring-Contract.md)
for event IDs, rounding and replay.

## Reproduction and checks

Use the [project setup](../../../README.md). The first command verifies the archived
HMC comparisons without downloading any recordings. The second rebuilds the offline page
from both comparison archives.

```sh
python -m prep.reference.n3_report --archive
python -m prep.reference.n3_explorer
```

For a fresh fit, place the original 19 development recordings in the Phase 2 cache.
These commands leave the model fixture unchanged. Check the resulting candidate against
the frozen file before proceeding. Small numerical or input metadata differences across
platforms can change file hashes.

```sh
python -m prep.reference.spectral_cohort
python -m prep.reference.n3_observed
python -m prep.reference.n3_fit --workers 4
python -c "from pathlib import Path; assert Path('prep/out/phase3/candidate.json').read_bytes() == Path('prep/fixtures/n3_model_v4.json').read_bytes()"
python -m prep.reference.n3_reserve
python -m prep.reference.n3_reserve --evaluate --frozen-model prep/fixtures/n3_model_v4.json --model-sha256 99e1ec590e0741cd021bbfdd64d68c38a310c9f9efc6ec21ab33e10a97f90c9c
python -m prep.reference.n3_evaluate --workers 5 --model-sha256 99e1ec590e0741cd021bbfdd64d68c38a310c9f9efc6ec21ab33e10a97f90c9c
node --experimental-strip-types --no-warnings prep/reference/n3_schedule.mts
python -m prep.reference.n3_report
```

The independent pilot needs about 9.33 GB of downloads and 25.4 GB of space including
extracted files. Use the same cache path in both steps. Numerical results go to
`prep/out/phase3`. Running `--compare` with both intermediate reports already present
does not require the raw data.

```sh
python -m pip install -r requirements-anphy.txt
python -m prep.reference.fetch_anphy --workers 3
python -m prep.reference.spatial_benchmark --synthetic --jobs 3 --anphy prep/realdata/anphy --compare
python -m prep.runner --tier all --seeds 6
```

Windows verification used Node 25.5.0, Python 3.11.9 and Chrome. 152 Node, 180 Python
and six browser tests passed. Registry, type, literal, calibration, projection, privacy
and production checks passed. In the [Reference ledger](gates.json), ten arms passed.
Four positive arms (G1a, G1b, G3 and G5) retain descriptive measurements. These checks
apply to Reference. The [identity check](reference-identity.json) matched the 0.13.0
Reference and v3 signals, auxiliary channels and event lists in all six states at seed
80001 for 90 seconds. A clean Linux run remains outstanding.

Data credits and processing details are in [LICENSE-DATA](../../../LICENSE-DATA.md).
The external sources are [HMC v1.1](https://doi.org/10.13026/t79q-fr32) and
[ANPHY-Sleep](https://doi.org/10.17605/OSF.IO/R26FH) from [Wei et al.](https://doi.org/10.1038/s41597-024-03722-1).
