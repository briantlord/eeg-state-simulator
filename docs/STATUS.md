# Current status — Application 1.1.0 and generator 0.18.1

Updated 14 December 2026. See the [user and export guide](validation/release-v1/README.md),
[scientific checks](validation/release-v1/SCIENCE.md) and
[file compatibility guide](validation/release-v1/README.md#replay-compatibility).

**Use Examples → Alpha fades into theta** for a one-minute tour. Edit
the timeline in Compose, inspect the mixture, set up pipeline A in Process,
and compare B at shared times. Export an **Experiment ZIP** for all editable
branches and the active recording's exact voltages, isolated tracks, settings
and results. Open the original ZIP to check a replay or extract its files.
The preview is separate. Fixed can transfer compatible 120 s Reference
recordings to Compose.

## Changes and measurements in 1.1.0

| Area | Result | Scope |
| --- | --- | --- |
| Source controls | The generator captures separate layers in one pass through the Reference recording. Compose, Inspect and Process share a worker and cache. | The checks covered 168 source controls, 144 insertions and 90 reference conditions. Fitting ICA without exclusions preserved every mixed sample in 252 cases. |
| Processing | Symmetric FastICA uses a tanh nonlinearity. Removing IC 1 reduced error in 166 of 234 cases with added artifacts. | All 18 clean controls worsened. No ECG-only or mains-only case improved. Of 4,752 directions, 213 missed convergence across 16 fits. |
| Blink example | With linked mastoids and the 60 Hz notch, excluding IC 1 reduced error from 5.14 to 2.74 µV RMS. | Neural distortion rose from 0.83 to 2.15 µV RMS. In the separate unfiltered blink-only tests, all three N3 cases worsened. |
| Recording exports | All four example archives replayed offline. The reader checks covered 1,167,360 lead-samples per format and 31 annotations. | SciPy recovered the SET doubles exactly. MNE EDF+ error was below 0.002475 µV. EEGLAB application testing remains open. |
| Replay | New project, lab and ZIP exports record replay version 2. Patch releases in the same 1.1 series can replay compatible ZIPs. | Keep the original app for 1.0 ZIPs. The editor checks any excluded ICA maps before restoring older settings. |
| Runtime data | The app reads a [compact registry](../gen/registry-runtime.json), [frozen model coefficients](../data/models/) and [calibration](../data/snr_calibration.json). | The generator retains version 0.18.1. Fixed checks the recording fingerprint, regenerated sample digests and report before accepting an archived comparison. |

## Earlier releases and studies

These results belong to the versions tested through 1.0.0. The earlier ICA
measurements used a different solver and convergence criterion.

[Phases 17–20 studio guide](validation/studio-v1/README.md),
[Phase 18 timeline](validation/studio-v1/timeline.md), [Phase 19 paired benchmarks](validation/studio-v1/comparison.md),
[Phase 16 processing lab](validation/lab-v1/README.md),
[Phase 15 artifact mixer](validation/artifacts-v1/README.md),
[Phase 14 source mixer](validation/mixer-v1/README.md),
[Phase 13 sigma analysis](validation/sigma-v1/README.md),
[offline component comparison](validation/sigma-v1/Sigma-Comparison.html),
[Phase 12 participant model](validation/pooled-v9/README.md),
[offline two-night comparison](validation/pooled-v9/Pooled-Comparison.html),
[Phase 11 Python measurements and replay](validation/research-v1/README.md),
[Phase 10 fixed-recording experiment](validation/0.20.0/README.md),
[Phase 9 measurements](validation/0.19.0/README.md),
[Phase 8 findings](validation/0.18.1/README.md),
[slow-wave comparison](validation/0.18.1/Slow-Wave-Comparison.html),
[Phase 7 findings](validation/0.18.0/README.md),
[Individual v8 comparison](validation/0.18.0/Individual-Comparison.html),
[Phase 6 findings](validation/0.17.0/README.md),
[Adaptive v7 comparison](validation/0.17.0/Adaptive-Comparison.html),
[Phase 5 findings](validation/0.16.0/README.md),
[interactive comparison](validation/0.16.0/Traveling-Comparison.html), [regional comparison](validation/0.15.0/Regional-Comparison.html),
[Phase 4 measurements](validation/0.15.0/README.md), [Phase 3 measurements](validation/0.14.0/README.md),
[N3 comparison](validation/0.14.0/N3-Comparison.html),
[Phase 2 measurements](validation/0.13.0/README.md),
[interactive spectral comparison](validation/0.13.0/Spectral-Comparison.html),
[Phase 1 measurements](validation/0.12.0/README.md),
[earlier corrections](validation/0.11.1/README.md) and [scoring contract](Scoring-Contract.md).

| Area | Result | Scope |
| --- | --- | --- |
| Interchange | 1,167,360 lead-samples per format and 31 annotations across four examples | SET doubles matched exactly in SciPy and MATLAB's native reader. MNE EDF+ error was below 0.002475 µV. MathWorks service error 5201 blocked the EEGLAB application test. |
| Signal checks | 168 source controls, 144 insertions and 90 reference conditions passed | Disabled processing and fitting ICA without exclusions preserved every sample in 252 cases. |
| ICA | Removing IC 1 improved 165 of 234 contaminated recordings | All 18 clean cases worsened. No ECG-only or mains-only case improved. 98 of 4,752 fitted directions missed convergence. |
| Usability | An automated first-use walkthrough completed the example, comparison and ZIP replay | A rapid branch-switch bug was corrected and retested. Human usability testing remains open. |
| Experiment identity | A round trip through Compose and Inspect returned exactly the original ICA report | Thirty-second blink example, IC 1 excluded. An independently reopened project gave the same report. |
| Timeline | 30, 60 and 120 s editable Reference recordings | Duration changes regenerate the whole recording. A one-minute offline test matched all 291,840 mixed lead-samples. |
| Paired processing | Shared sample masks for error, individual coverage and lost energy | A 50 µV rejection limit in the one-minute example kept 12,569 of 15,360 time points in common with no rejection. |
| Distribution | Identical HTML across five network-disabled workflows | Chrome replayed the two archived Fixed reports. A local production server also passed a seven-workspace mobile smoke test. |
| Processing lab | Checked 437,760 exported lead-samples across three conditions | In the blink example, excluding IC 1 after the 60 Hz notch reduced error from 5.14 to 2.75 µV RMS and increased neural distortion from 0.83 to 2.15 µV RMS. |
| Artifact mixer | Eight independently controlled additions | In the offline check, bypass restored the edited recording exactly. A saved preset reproduced both the mixed EEG and its event intervals. An older custom N2 preset yielded identical samples. |
| Source mixer | Neutral output matched all 30 state and reference combinations | The offline alpha test halved O1 RMS at half gain and moved the measured peak from 9.93 to 12.40 Hz. The saved preset regenerated identical CSV bytes. |
| Sigma source analysis | Slow spindles drove most of the simulated night changes | With 64 fresh profiles, frontal stability rose from 0.643 to 0.973 after removing slow spindles. The generator still includes them. |
| Pooled v9 research model | Seven of eight simulation checks passed | Frontal night stability improved from 0.090 to 0.517 and missed the 0.550 target. Regional correlation rose from 0.510 to 0.843. No new human validation. |
| Python research workflows | One verified signal read per epoch in six sampled workflows | The same eight archived rows and N2 comparison required 77 signal reads, down from 200. |
| Two-night replay | 400 of 400 regenerated signals and 3,200 of 3,200 endpoint values matched | All eight synthetic summaries and both human selections reproduced. Human results used saved night-level measurements. |
| Paired high-pass experiment | Same continuous recording and shared sample bounds | Fz phase-fit amplitude changed from 9.057 to 0.763 µV in the 300 s example. All 30,720 data rows in the crop agreed with the original. |
| Replay | Local HTML, report, paired CSV and full EEG | Chrome replayed the production report offline. Keep original files because exact regeneration depends on runtime math. |
| Browser | Independent workers for preview, continuous, fixed, mixer, lab, comparison and project jobs | Local median reference change fell from 2,044.6 to 33.6 ms on a 300 s N3 record. Initial generation still took about two seconds. |
| Signal reuse | One continuous record and up to four preview streams | Preview cache is limited to 96 MiB of typed arrays. Paused traces repaint on edits and resize. |
| Phase 9 compatibility | All 15 paired numerical comparisons matched | All three records of a Phase 8 batch verified and resumed without regeneration. |
| Phase 8 compatibility | 50 paired 0.18.0 cases matched | All six states, seven choices and eight N3 participant settings. |
| Pz spectrum | Matched filter history and fixed power scale | Segment summary can include later samples. Trace to playhead stops at the cursor. |
| N3 events | Opt-in balanced-v1 shape | A complete event has zero signed area. In the released shape, so_rdsym controls the negative fraction. |
| Release | Shared `physiology-v1` | Match seed, duration, state, options, version and platform for reproduction. |
| Calibration | 3.4836158752441406 dB | The named 30 s fixture with neutral infra-slow gain reaches 20.3385% occupancy. |
| Alpha morphology | Full-record shaping | No unprocessed suffix in 30, 90, 120, 300 or 600 s tests. |
| Clinical filter | Continuous state and zero-phase look-ahead | Default 0.005 Hz high-pass remains a preview on short records. |
| Full-band comparison | 0.1 Hz high-pass | The comparison excludes the first and last 28.73 s. Use 300 or 600 s to examine the lower band. |
| Cardiac controller | Identical split and continuous ECG | Six states, 20 seeds each, 1,200 s per record. |
| Infra-slow activity | Weighted power and cross terms | N3 targets delta and theta. The amplitudes remain provisional. |
| Events | Schema 3 | Signed projections, sampled bounds, applied gain and suppression. Median all-event spindle F1 at Cz is 0.549. |
| Export and batch | Schema 9 | Staged publication, SHA-256 receipts for all new exports and verified signal and physiology reads. See [batch usage](Batch-Generation.md). |
| Projection | 94 entries, 21 channels | The local forward-model rebuild matches the committed weights. Changes to derivation inputs invalidate the cache. |
| Verification in 1.0.0 | 317 Node, 502 Python and 50 Chrome tests passed | The six-seed release check executed 14 scientific arms. All ten with thresholds passed on Reference. Positive G1a, G1b, G3 and G5 remain descriptive. |
| Individual N3 | Six human and 40 simulated pairs per model | Posterior sigma IQR moved from 2.56 to 1.02 µV² against 0.96 in humans. Frontal rank stability fell from 0.802 to 0.125 against 0.886. |
| Phase 7 scalp | Three additional ANPHY-Sleep recordings | Sigma covariance distance rose from 0.116 to 0.201 across matched profiles. The direction persisted when omitting each participant in turn. |
| Phase 7 direction | Ten matched simulated profiles | Primary and lateral scores responded in all ten reversals. Only the primary mean changed sign. |
| Phase 7 HMC | 985 screened epochs from ten new nights | Both profile panels had 2.50 waves/min against 2.19 in humans. The interval for joint error change includes zero. |
| Adaptive N3 | Four new ANPHY-Sleep participants | Full, delta and sigma covariance error fell 35%, 36% and 73% versus v6. Sigma log-power correlation increased to 0.696 against 0.554 in humans. |
| Phase 6 repeatability | 12 eligible human pairs and 20 simulated pairs | Frontal sigma rank correlation reached 0.847 versus 0.818 in humans. The simulated between-person IQR was 8.45 versus 3.24 µV². |
| Phase 6 delay | Ten matched simulation seeds | Reversal changed the score by 16.5 percentage points on the standard probe and zero on the Fz/Pz variant. |
| Phase 6 HMC | 1,084 screened epochs from ten more nights | V7 had 3.10 detected waves/min against 3.20 in humans. The change in joint error versus v6 remained uncertain. |
| Traveling N3 | Six scalp recordings and ten HMC nights | Spatial summary error fell 13.2% versus v5. Full and sigma covariance errors rose 6.0% and 31.1%. Slow-wave rates were 2.4/min in v6, 2.6 in v5 and 2.67 in HMC. |
| Delayed activity | 78.125 ms across the source path | 18/200 v6 and 14/120 human side-epochs passed the timing screen. These estimates do not establish propagation direction. |
| Two-night stability | 18 eligible Sleep-EDF pairs and 20 simulated pairs | Frontal sigma power rank correlation was 0.711 across people versus −0.054 in v6. Separate recording seeds were used for each night. |
| Regional N3 | Three new ANPHY-Sleep confirmation nights | Spatial error was 0.409 for HMC v4, 0.298 for Regional v5 and 0.282 for Reference. Sigma power correlation worsened in v5. |
| Slow-wave preservation | Ten new HMC nights | Detected waves per minute rose from 3.80 to 4.40 versus 3.63 in humans. The interval for the change in joint HMC error includes zero. |
| Phase 4 participants | Eight profiles with three recordings each | Slow-wave rate IQR was 2.10/min across profiles versus 0.45/min within a typical profile. The shared recording seeds distinguish this from the Phase 5 design. |
| Paired N3 evaluation | 54 records across three durations | At 600 s, median YASA rates were 5.80/min for Reference, 1.55 for v3, 3.50 for v4 and 3.39 for humans. |
| Variation across people | V4 rates have a narrower spread | Interquartile range 3.28–3.73/min across v4 seeds versus 2.18–4.84/min across people. |
| Independent spatial pilot | Three ANPHY-Sleep recordings, 19 scalp electrodes | Median delta log-power correlation was 0.407 in humans and 0.692 in v4. See [the spatial results](validation/0.14.0/README.md). |
| Slow-wave scoring | Operational C3-A2 proxy | 16 of 36 N3 epochs qualify, compared with zero in N2 and one in attenuated N3. |
| Respiratory readout | Sensitive to several mechanisms | G4 uses enlarged modulation. At released strength, N2 median exponent coupling remains higher with the mechanism off. |

## Next simulator work

Open questions include how people use the editor, whether EEGLAB
`pop_loadset` preserves the exported signals and events, and which
processing choices preserve neural activity across states and artifact types.

Keep the experimental population models and their prior results available
for replay. The current priority is direct control over simulated signals.
The [architecture review](Architecture-Review-0.18.0.md) records earlier
engineering work and remaining research workflow ideas.
