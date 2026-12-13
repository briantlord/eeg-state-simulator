# EEG State Simulator | Scientific and engineering review

**13 December 2026 · v0.11.0 · `physiology-v1` · `1c226a2` plus four local avalanche scripts**

[Test failures](#1-what-the-current-tests-miss) · [Sleep spectra](#2-what-i-would-change-in-the-physiology-model) · [Data integrity](#3-protect-data-integrity-before-scaling-up) · [Research and teaching](#4-build-one-experiment-people-will-remember) · [Reproduction](#5-verification-and-reproduction)

## Recommendation

Make the next release answer one question reliably. **When the underlying signal stays fixed, how much can the analyst change the conclusion?** This is already a useful simulator for teaching and a promising instrument for evaluating EEG methods. Its named random streams let you alter a single mechanism while keeping unrelated draws fixed. I would withhold claims about population realism, criticality, and classifier performance on people.

The most valuable parts are the separate mechanisms, projection model, versioned exports, explicit parameter uncertainties and willingness to retain failed tests. Keep them. The biggest risk is the gap between what the generator actually put into the samples, what metadata describes, and what a benchmark counts. Several checks pass while those three differ.

| Decision | Recommendation | Evidence needed to move on |
| --- | --- | --- |
| Before publishing scores or scaling datasets | Correct event truth, signal processing, identity and export checks | Reconstruct injected contributions, pass nulls and mutation tests, publish a versioned correction |
| Before fitting more physiology | Separate absolute power, spectral allocation, recording effects and spatial dependence | Replicate improvements outside fitting subjects, across montages and durations |
| First substantial addition | Give the user synchronized, paired experiments on a fixed record | One-click replay of an analysis change with identical input samples |
| First paper candidate | Quantify reference dependence of apparent EEG avalanches | A known-propagation control, matched surrogates, and a held-out human replication |
| Defer | Full-night staging, additional named states, a second generator in Python, large ML training sets | Stable within-state models, subject variation, continuous synthesis and evidence of transfer |

**The first three changes I would commission** are a versioned correction to spindle truth and scoring, a shared respiratory estimator with zero-effect tests, and a full-record alpha and filtering repair. In parallel, fix the dataset fingerprint and output checks before creating another large batch. Preserve the current fixtures and record the old and new results side by side. Recalibrate only after changes to waveform generation are complete.

## 1. What the current tests miss

### Spindle labels exclude an entire subtype

The project calls G3 an all-event comparison with YASA at Cz. I regenerated its six 600-second N2 records, seeds 1000–1005. I kept the detector, channel and overlap matcher fixed and changed only the list of injections it saw.

| Candidate list | Slow | Fast | YASA detections | Matched detections | Median per-seed F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current G3 | 222 | 0 | 106 | 92 | 0.5694 |
| All injected spindles | 222 | 52 | 106 | 106 | 0.5492 |

Fourteen apparent false positives became matches. The modest F1 change conceals the larger problem. The reported test tells us nothing directly about recall for fast spindles. Including all events is a sensitivity analysis. A scalp detector cannot reasonably be required to recover every latent event equally well at one electrode.

[Event synthesis](../src/core/generators/graphoelements.ts) draws a different signed projection per event, but `makeEvent` calls `topChannels` on the fixed leading mode. Its positive-only cutoff is 0.25. The fast-spindle template at Cz is **0.24536**. [G3](../prep/gates/g3_spindles.py) drops any injection whose metadata lacks Cz. The [exporter](../bin/eegsim-export.mts) also records the base map where the [topography check](../prep/gates/g6_topography.py) expects the applied field.

**Repair.** Store a stable event ID, realized signed weights, channel delays, intended and observed sample bounds, truncation, suppression and applied gain. Keep the nominal source amplitude separate from observed peak-to-peak amplitude. Record enough waveform parameters to replay the event, or provide an optional isolated component. Test that summing isolated events reproduces the full-minus-suppressed waveform at every channel. Report all-injection recall, recall by subtype, and detection versus measured local contrast under each reference. Use one-to-one matching with a declared overlap rule and assess its sensitivity. For external comparison, match the C3 derivation and preprocessing used for MODA [6]. Precision requires accounting for detections that could match either subtype.

Keep G6 as a template test. Add an output test based on power or absolute field magnitude. Averaging signed frontal alpha weights currently produces an infinite posterior/frontal ratio. Using all alpha modes and the same electrode groups gives a finite model power ratio of **6.78** under independent equal-variance drives. This calculation describes the projection only.

### A constant-amplitude signal acquires respiratory coupling

A 300-second unit sine at 10 Hz has no injected amplitude modulation. I paired it with independently generated natural respiratory phase at 256 Hz, seed 20260728, then applied the 8–12 Hz [amplitude helper](../src/analysis/coupling.ts). Both estimates below use the identical running-RMS envelope.

| Respiratory timing | Current estimated depth | Intercept + sine + cosine regression |
| --- | ---: | ---: |
| Wake EC | 35.71% | 0.037% |
| N2 | 33.38% | 0.045% |
| N3 | 35.08% | 0.035% |

Inspiration and expiration occupy unequal time. Even a constant envelope has a nonzero phase vector under this timing. The direct voltage helper also returns 0.334 µV on a constant 1 µV input in N2. This is an estimator problem. The [released exponent experiment](../prep/reference/released_coupling.mts) already fits an intercept, so this finding does not invalidate its archived results.

**Repair.** Share a harmonic fit with an intercept and checks on phase coverage. For amplitude, divide the fitted sinusoid magnitude by the intercept. For voltage, keep the magnitude in µV. Test zero input, DC, unmodulated carriers, known depths and phases, varying breath asymmetry and short records. Re-run the earlier paired periodic-amplitude probe, where some bias can cancel. For uncertainty, resample at the record or breath-block level.

The released exponent result deserves its own demonstration. In N2 the [archived](Stabilization-0.11.0.md) median estimated depth was 0.173 with exponent modulation and 0.178 without it. The on arm was larger in only one of six pairs. Show the change in the fitted sine and cosine coefficients alongside each arm. A strong phase association can have multiple causes.

### The waveform changes partway through an otherwise stationary setting

[Alpha shaping](../src/core/generators/oscillations.ts) transforms only the largest power-of-two prefix. At 256 Hz, the last **26 of 90 seconds**, **56 of 120 seconds**, **44 of 300 seconds** and **88 of 600 seconds** skip shaping. Wake EC and REM can therefore have a deterministic change in morphology and harmonic content within one record. A 30-second training record changes after 16 seconds. This matters for burst, waveform and cross-frequency analyses [4].

Use a padded analytic transform with tested boundary extension and crop, or overlapping transforms with valid centers. Test cycle asymmetry, power and harmonic ratios before and after the old cut points across many seeds and lengths. Revisit alpha fits and any avalanche result using these records after the fix.

### Filter response in the scroll differs from the plotted ideal

The default [filter](../src/core/filters/hpf.ts) runs forward and backward with fresh state on each 90-second segment. At 0.008 Hz the segment contains just 0.72 cycles. The steady-state coefficient gain is 97.7%. The measured output/input RMS was **38.4% for a sine** and **68.5% for a cosine** of that frequency. With 600 seconds of true surrounding signal on each side, the cropped sine recovered 97.7%. The surrounding duration is a diagnostic, not a proposed fixed padding rule.

At the first N3 join, seed 20260728, linked mastoids, the presentation correction made the raw traces continuous to numerical precision. Independent filtering introduced a maximum jump of **34.6 µV**, with 15.2 µV RMS across 19 leads. This finding concerns the scrolling display. The continuous raw export does not inherit that display join.

Carry state through causal blocks. For zero-phase analysis, process a continuous record with measured settling margins and mark unreliable edges [3]. Label the curve as steady-state response, give the highlighted measurement interval, and reserve quantitative infra-slow interpretation for sufficiently long windows. Clip event overlays to actual rendered support. For example, an N3 spindle at 89.812 s under seed 6 extends visually into the next segment although its remaining waveform was cut off.

### Additional corrections before another evidence release

| Area | Finding | Action and regression test |
| --- | --- | --- |
| Infra-slow truth | [Composition](../src/core/generators/compose.ts) records powers before [mixing](../src/core/generators/infraslow.ts). In the first N3 mode, seed 20260728, 30 s, values of 31.77 and 13.89 µV² become 15.88 and 6.94 after the 50/50 variance split. | Report weighted contributions and their cross term separately. Test reconstruction of the combined mean square. Resolve the carrier list once, since N3 adds theta after assigning infra-slow gain only to delta. |
| ECG continuity | [The cardiac controller](../src/core/generators/cardiac.ts) rounds and clamps a fractional R-peak lookup at chunk end. N2 seed 339, 2 × 90 s versus 180 s, differs by up to 28.97 µV in the second chunk. | Define a chunk-independent lookup using floor or look-ahead. Test randomized splits, including fractional boundary peaks. |
| Exponent recovery | [G1a](../prep/gates/_g1_common.py) reads a single knee. The N3 generator mixes 80% source variance at 1 Hz and 20% at 8 Hz. | Measure single-component recovery separately. Treat a single fitted knee on the mixture as an effective description. Read the full component list. |
| Off-frequency control | [G4 null](../prep/nulls/g4_offfreq.py) uses a two-sided sign test but sets negative power changes to zero. In a mock with twelve 0.20-to-zero pairs it passed with effect zero and p = 0.00049. The reverse failed. | Declare one-sided excess power if that is the intended claim. For contamination in either direction, use paired complex changes and a predefined practical margin with uncertainty. Keep the enlarged fixture separate from released-strength recovery. |
| Evidence format | Both the archived and newly written gate JSON fail standard parsing because of `NaN` and `Infinity`. `--only G99` returns PASS with no tests. `--tier slow` skips G3 because its prerequisite is missing. | Emit null plus reason, enforce strict JSON, reject empty or unknown selections, and include required dependencies. Preserve the old snapshot and add a correction notice. |

## 2. What I would change in the physiology model

### Fit the spectrum that is missing

I verified the hashes of the 19 HMC development nights, regenerated the six protocol seeds and reproduced each archived pooled delta fraction to within 10⁻⁷. I then changed the aggregation, reference and source gain separately. These are exploratory comparisons on development data. I left the five reserved recordings out of the new analyses.

For each 30-second epoch, I averaged Welch power across the same four derivations before taking the delta-to-total ratio. “Typical” is the median of those ratios within each person or seed, then the median across people or seeds. “Pooled” divides total delta energy by total broadband energy within each person first. The latter gives high-power epochs more influence. I retained the [original protocol](../prep/reference/t1m1_state_realism.py) and its frequency-bin conventions so the comparisons isolate that distinction. The four leads were F4−M1, C4−M1, O2−M1 and C3−M2. Continuous filtering was 0.3–35 Hz. The Welch windows were four seconds with 50% overlap. The delta mask included frequencies from 0.5 up to but excluding 4 Hz, and the denominator spanned 0.5–30 Hz.

| State | People | HMC pooled | HMC typical | Released typical | 0 dB typical | Rhythms and events nearly muted |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scored wake vs wake EC | 19 | 87.5% | 49.0% | 18.6% | 22.0% | 26.4% |
| N1 | 18 | 81.4% | 59.3% | 13.5% | 16.7% | 21.4% |
| N2 | 19 | 75.6% | 68.7% | 48.4% | 59.2% | 74.8% |
| N3 | 18 | 83.6% | 83.3% | 87.0% | 85.1% | 79.6% |
| REM | 19 | 74.1% | 64.9% | 9.9% | 12.6% | 16.9% |

The released gain is +3.4836 dB, about 1.49× voltage, fitted on one N3 fixture. The 0 dB arm returns rhythmic and event amplitudes to their registry settings. The −200 dB diagnostic gives them 10⁻¹⁰ gain while preserving the other mechanisms. Each synthetic arm uses the same six seeds, each five minutes per state. This is a sensitivity analysis, with no proposed new gain.

Three observations change the modeling priorities.

1. **N1 has nearly the right total power in the wrong frequencies.** Typical 0.5–30 Hz power was 130 versus 131 µV², human then synthetic. Delta was 63 versus 19 and theta 22 versus 64. In REM, alpha was 8.7 versus 55.6 and beta 5.4 versus 31.2 µV². Even after nearly muting rhythms, REM beta remained 30.6. Investigate how much power the aperiodic model allocates above and below the knees. Adding delta alone would increase total power.
2. **The discrepancy survives two sensitivity checks.** The highest-power 5% of epochs, rounded up, accounted for a median 44% of total N1 energy and 42% of REM energy in HMC. Those epochs deserve inspection, without presuming artifact. Separately, using F4−C4 and O2−C4 to cancel M1 yielded typical N1 fractions of 59.9% versus 13.7%, and REM of 64.5% versus 9.0%. Neither the original pooling rule nor a shared mastoid explains the gap by itself.
3. **N3 relative agreement obscures excess power.** Typical delta power was 362 versus 854 µV² and total power 458 versus 982 µV². The variable called `rms_uv` in the current comparison is 1.4826 × median absolute deviation, a robust scale estimate. Report it by name alongside actual RMS and absolute band powers. Keep all three.

The four HMC derivations come from clinical PSG [1]. In these 19 nights the electrode headers list a 0.2 Hz high-pass with a 35 Hz low-pass for 14 nights and 128 Hz for five. Scored wake has no eye-closure label. The original cap takes the first 120 qualifying epochs per state, with a minimum of 20. Synthetic records have ten epochs each. Real EOG, movement, clinical differences, hardware filtering and unequal sampling can influence these comparisons. They do not identify a unique neural source.

### A practical fitting sequence

1. **Freeze a new analysis plan first.** Version the estimator. Report pooled and typical spectra, percentiles, absolute power, narrowband peaks, topography and distributions of two-second log-power changes. Sample equal-duration blocks throughout the night. Report all epochs alongside an independently defined quality-controlled subset using EOG, EMG, discontinuities and signal quality. Stratify by EDF filter metadata. Retain the original protocol for comparison.
2. **Run a small factorial experiment on development nights.** Cross the present 12 Hz N1 and 20 Hz REM knees with alternative slower and mixed-timescale backgrounds. Cross those with state-specific rhythm gains and an observation model with ocular and slow electrode artifacts. Compare expected spectra after projection, reference and acquisition filtering. Fit a small set of identifiable parameters. Publish near-equivalent solutions if different mechanisms explain the same statistics.
3. **Keep the named calibration fixture as a software regression.** With its exact options, scoring just the first 30 seconds of requested 30, 60, 90, 180 and 300 s records gave 20.34%, 20.22%, 12.07%, 15.03% and 14.34% occupancy. Duration is part of the current random realization. Use a distribution of seeds and durations for physiological calibration. Independently validate N3 slow waves, spindle amplitudes and waking rhythms.
4. **Measure spatial behavior beyond a single maximum.** HMC cannot test 19-lead sleep covariance. [ANPHY-Sleep](https://doi.org/10.1038/s41597-024-03722-1) provides 83-channel overnight EEG from 29 healthy adults with staging and artifact information [2]. Map directly shared electrodes, common reference and passband, and respect acquisition discontinuities. Compare distance-dependent correlations, covariance eigenvalues, band-power maps, lagged coherence, and cofluctuations of log power. Evaluate template uncertainty by changing the head or sensor geometry separately from physiology.
5. **Reserve people before retuning.** Use participant-level development folds and a new untouched external set. Keep related records and all paired variants together. Compare generated-to-real discrepancies against real-to-real variability under the same pipeline. A blinded real/synthetic classifier is useful for locating shortcuts. Failure to distinguish the groups by one classifier cannot certify realism.

One spatial assumption deserves a targeted experiment. The [composition code](../src/core/generators/compose.ts) applies the same stochastic gain to every background mode and channel-local residual. In three paired 180-second runs, seeds 1000–1002, median pairwise correlation of two-second log 30–45 Hz power across 19 as-generated scalp channels was 0.59–0.64 in N2. Setting only `backgroundEnvelopeDepth` to zero reduced it to 0.05–0.11. This is an internally generated common drive. Test global, regional and local envelopes against recordings before interpreting envelope connectivity. Also clarify the provisional 20% local share. The code uses peak loading to scale all residuals, which implies local background shares of about 20% at C4, 34% at Fp1 and 38% at A1 under independent source modes before referencing.

## 3. Protect data integrity before scaling up

| Priority | Reproduction in isolated scratch runs | Recommended change |
| --- | --- | --- |
| First | Changing only Cz's y coordinate from 0 to 0.1 changed 1,297 samples in an N3 epoch, maximum 1.60 µV, while the recipe ID and manifest were unchanged and calibration replay passed. | [Fingerprinting](../src/io/provenance.ts) omits the montage used for travel delays. Hash every runtime data input. Mutate each input in tests and require a different recipe and refusal to resume. Give the cached lead field a separate derivation manifest keyed by anatomy, montage, solver, versions and settings. |
| First | Reusing a two-epoch destination for a one-epoch export without CSV left an old CSV and an extra epoch. The Python reader could still open the stale epoch. Missing `events.json` became an empty event list. | [Standalone export](../src/io/epoch_dir.ts) should stage into a new directory, validate and publish atomically. [The reader](../prep/epochio.py) should enforce schema, bounds, file set, channels, sample counts, timing and finite samples. Distinguish lost truth from zero events. |
| First | [Batch verification](../src/io/batch.ts) accepted an extra out-of-range record directory that resume rejected. The documented glob would consume it. | Use one inventory check for both paths. Read only the records enumerated by the recipe and validated receipts. Report partial directories separately. |
| First | Standalone seeds 0 and 4,294,967,296 produced identical signals. An extreme finite `--snr-db 7000` completed with zero finite values in 161,280 samples. | Share the batch unsigned 32-bit validation across UI, exporter and API. Check derived gains, sample counts, allocation limits and signal finiteness before publication. |
| Before ML | Record index modulo six determines the default class. The seed is the starting seed plus that index. Every sixth record can be a single class. | Offer signal-only loaders, stratified splits by subject and record family, explicit label tables, and a metadata-only shortcut test. Do not interpret synthetic test accuracy as human generalization. |

Keep the efficient binary epoch layout. Add sample-aligned respiratory belt, respiratory phase, ECG, R peaks and optional EOG/EMG to a separate stream with units and clock metadata. Preserve high-precision truth in the native format. Provide a thin MNE reader and an EDF+ or BIDS-compatible export with round-trip checks for units, timing and quantization. A single generator shared by the browser, CLI and Python wrapper is easier to validate than two implementations.

## 4. Build one experiment people will remember

### Start with the avalanche pilot

The four uncommitted avalanche scripts contain the clearest new result. I recalculated the paired contrasts from the local CSV and checked the tail counts from the pilot JSON. Each underlying full record is identical before the choice of reference. The primary comparison ranks positive excursions separately per electrode and retains 29 peaks per electrode over 290 seconds. That fixes 551 peak events before boundary exclusion. Consecutive occupied 7.8125 ms bins define an avalanche.

| State | Linked mastoids | Four-neighbor Laplacian |
| --- | ---: | ---: |
| Wake EC | 1.75 | 1.09 |
| N2 | 1.81 | 1.22 |
| N3 | 1.59 | 1.11 |

Values are medians of the three record means, in events per avalanche. Across three states × three seeds × three peak quotas × five bin widths, linked mastoids gave larger mean sizes in every comparison. The median paired increase relative to Laplacian was **49.4%** (range 23.2–73.4%). In the stripped-down background arm the median was still **36.2%**. These are repeated analyses of nine full records and their matched variants. There are only three distinct seed values.

The separate threshold-based pilot had 44 eligible tails among 72 primary conditions. The geometric alternative had lower AIC in 38 of 44. The fixed-tail power law was rejected in 24 at nominal 0.05. Those counts are descriptive and dependent. The strongest result concerns how spatial processing affects detected clustering. It cannot establish critical dynamics, identify the best reference, or establish that real EEG avalanches are artifacts. The Laplacian changes spatial sensitivity as well as reference.

**Candidate paper question.** How much of a measured change in scalp avalanche statistics can be produced by projection, common gain and spatial filtering at fixed event rate, and which analysis retains sensitivity to known propagation? Prior simulation work establishes measurement overlap as a concern [5]. The contribution here would be a controlled EEG-specific comparison with state-dependent signals, realistic forward projection and external replication.

1. Replace source-text patching in `prep/reference/avalanche_ablation.mts` with explicit component access. Preserve the excellent bit-identical baseline and reconstruction checks. The two Python scripts hard-code several numerical conclusions into regenerated reports. Compute them from the tables and read only hashed files in the manifest.
2. Cross independent sources, instantaneous common drive and a positive control with known propagation strength, delays and branching structure. Project the same latent events through different heads and montages. Include a no-propagation model matched on marginal spectra and covariance. As in connectivity benchmarks [7], score detection and direction separately. Retain event times when testing observation changes.
3. Compare independent phase randomization with a shared phase rotation per frequency across channels. The latter preserves cross-spectra. Sweep polarity, fixed versus adaptive thresholds, bin width, filter settings and channel count. Report size, duration, multi-event fraction and error in recovering the simulated condition.
4. Predeclare a primary contrast, uncertainty across independent simulated records and a subject-level human replication. A useful method should distinguish the known positive control from its matched null while resisting changes of reference. Use held-out people to test the predicted reference effect, without assuming their underlying propagation is known.

### Give the browser a paired experiment mode

The trace is readable and the constant voltage scale is worth keeping. Much of the explanation sits in small sidebar text, far from the waveform being interpreted. The strongest upgrade is a shared cursor and a frozen record with two synchronized views. Change one variable and see the measured difference. Show a small scalp map, the event list, raw and processed measures, and an option to hide truth until a student has made a prediction.

| Preset | Hold fixed | Change | Show |
| --- | --- | --- | --- |
| Apparent avalanches | Underlying EEG and peak quota | Reference or bin width | Peaks, occupied bins and paired mean size |
| Breathing and apparent coupling | Breath sequence and background draws | Mechanical artifact, neural modulation or filter | Injected mechanism, fitted phase vector and paired difference |
| Missed spindles | Event ID and waveform | Lead, reference or background contrast | Realized field, detector overlap and misses by subtype |
| Limited-channel acquisition | High-quality latent record | Select 16 leads, anti-alias and resample to 125 Hz, then add calibrated contact noise, dropouts and timing errors separately | Loss in event timing, spectral and coupling estimates |

The last experiment could help prioritize what to measure with a limited-channel lab setup. First benchmark the effect of sampling rate and montage alone. Estimate device noise from actual recordings before attaching a hardware name or claiming equivalence.

**Near-term UI work.** Label the Pz spectrum with the full 90-second segment it analyzes, including future samples relative to the playhead. Give PSD and filter gain separate units, support fixed axes, and offer an elapsed-only view. Keep the independently generated Fz overview distinct. While paused, preserve the playhead on matched changes or prefill a window instead of leaving a blank trace. Replace “new subject” with “new realization” and describe C3–A2 as the project's scoring proxy. Add accessible text equivalents for canvas measurements. Move generation to a worker with cancellation and cache the underlying record separately from processing.

### Architecture for the next releases

Keep the TypeScript generator authoritative. Break up [composition](../src/core/generators/compose.ts) along the actual scientific steps. Resolve a recipe, draw latent processes, generate components, project them, add observation effects, then derive measurements. Expose optional component outputs at each step. A researcher should be able to mute one component while preserving every unrelated random draw, or explicitly request a new draw. Label the difference between muting a waveform and disabling its downstream causal effects.

After the current fixes, add explicit participant, session and realization seeds. Give participants persistent, empirically constrained traits such as alpha peak frequency, spatial weights and baseline cardiorespiratory rates. Add a session-level acquisition model. Only then build transitions with dwell times and continuous latent state. Long records require carrying oscillator, filter and event state across chunks. A chain of independently drawn presets cannot test transitions.

## 5. Verification and reproduction

I inspected the working tree, history, architecture, scientific and parameter ledgers, generated weights, CLI, UI, test suites, CI, retained evidence and current research outputs. I exercised current paths in a separate copy including the four local scripts. No generator, tests, configuration, calibration, reference data or existing research outputs were edited. Historical exploratory experiments received selective review.

| Check | Result on Windows, Node 25.5, Python 3.11 |
| --- | --- |
| Registry, cached projection, literal checks, TypeScript and production build | Passed. 291 registry rows, 94 projection entries, 21 channels. The literal check permits waivers. |
| Automated tests | 111 Node tests and 50 Python tests passed. All three browser tests passed in installed Chrome with the Vite server managed separately. Edge failed during launch before assertions, so the stock verification command did not complete. |
| Full scientific ledger, run separately | All 14 arms ran. Ten passed and four positive arms were record-only (G1a, G1b, G3, G5). G5 qualifying fraction was 0.44 on the held-out synthetic seeds. |
| Calibration and tracked-file privacy check | Passed. Stored occupancy replayed at 0.2033854167. |
| Limits | No fresh Linux CI run, cold anatomy regeneration, new human validation cohort or full rerun of the avalanche fixture generator. The avalanche analysis used existing local numerical outputs. |

The following review scripts reproduce the headline comparisons. Run these from the project root in the normal scientific environment at the reviewed revision. They write temporary synthetic exports and print results. The first two commands require no human recordings. The third uses the development recordings. The last needs the existing local avalanche outputs.

```sh
node --experimental-strip-types --no-warnings docs/review-2026-12-13/signal-probes.mjs
python docs/review-2026-12-13/spectral_review.py --spindles --gain
python docs/review-2026-12-13/spectral_review.py --spectra
python docs/review-2026-12-13/spectral_review.py --avalanches
```

[Signal and estimator probes](review-2026-12-13/signal-probes.mjs) · [Spectra, gain, spindles and pilot analysis](review-2026-12-13/spectral_review.py) · [Frozen protocol](../prep/fixtures/state_realism_protocol.json) · [Existing evidence](validation/0.11.0/README.md)

### External sources and their role

1. Alvarez-Estevez & Rijsman (2022). [Haaglanden Medisch Centrum sleep staging database, v1.1](https://physionet.org/content/hmc-sleep-staging/1.1/). PhysioNet, CC BY 4.0. Source of development recordings, derivations and acquisition details. The comparative summaries here are newly calculated.
2. [ANPHY-Sleep](https://doi.org/10.1038/s41597-024-03722-1) (2024). Candidate independent high-density cohort for spatial validation. [Data archive](https://doi.org/10.17605/OSF.IO/R26FH).
3. Widmann, Schröger & Maess (2015). [Digital filter design for electrophysiological data](https://doi.org/10.1016/j.jneumeth.2014.08.002). Practical evaluation of response and artifacts.
4. Gerber et al. (2016). [Non-sinusoidal activity can produce cross-frequency coupling without functional interaction](https://pubmed.ncbi.nlm.nih.gov/27941990/). Why waveform integrity matters.
5. Pinheiro Neto, Spitzner & Priesemann (2022). [Sampling effects and measurement overlap can bias the inference of neuronal avalanches](https://doi.org/10.1371/journal.pcbi.1010678). Prior work on sampling bias and criticality.
6. Lacourse et al. (2020). [MODA spindle annotations](https://doi.org/10.1038/s41597-020-0533-4). Use the 5,342 human-scored spindles from 180 people to benchmark morphology and agreement separately. Match C3 derivation, band and sampling rate before comparing with human performance.
7. Haufe & Ewald (2019, online 2016). [Benchmarking EEG-based connectivity estimation](https://doi.org/10.1007/s10548-016-0498-y). Precedent for testing recovery of known interactions separately from source localization and direction.
