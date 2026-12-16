# EEG State Simulator

A simulator of multichannel EEG, respiration, and ECG, with a browser app, reproducible signal
generation, a command-line exporter, and local batch dataset generation. Use it to explore how arousal state, physiological
mechanisms, referencing, and filtering affect synthetic signals.

**All displayed waveforms are synthetic.** The generator records its injected events and
mechanism settings so analysis can be compared with known inputs. Those inputs describe the
model; they do not establish that its output reproduces human physiology.

**Version 1.1.0** captures the individual source layers while generating the
Reference recording. Compose, Inspect and Process share the resulting signals.
Process now uses symmetric FastICA. The generator version remains **0.18.1**.

### Try an experiment

Open **Examples → Alpha fades into theta**, try **Compare → Jump to marker → Blink**
and choose **Export → Experiment ZIP**. The ZIP contains all editable branches
plus the active branch’s original samples, separate sources, artifacts and results.
Open it in the app for verified replay or extract it to analyze the original values.
Individual EDF+, EEGLAB SET, CSV and JSON downloads are also available.

The [1.1.0 checks](docs/validation/release-v1/SCIENCE.md) cover 168 source controls,
144 insertions, 90 reference conditions and 252 ICA fits. Removing IC 1 reduced
error in 15 of 18 blink-only cases. It increased error in all three N3 blink
cases and all 18 clean controls. Check both residual interference and neural
distortion before keeping an exclusion.

**Reopening older work.** Keep the original app with each experiment. Use
1.0.0 to replay a 1.0.0 ZIP. You can also extract it to read the original
samples or try opening its `project.json` in 1.1.0. The editor verifies
excluded ICA maps before restoring them. See the
[file compatibility guide](docs/validation/release-v1/README.md#replay-compatibility).

### Earlier releases

**Version 1.0.0** introduced [portable experiments and EEG exports](docs/validation/release-v1/README.md)
with EDF+, EEGLAB SET and verified ZIP replay.

**Phases 17–20** bring the recording, timeline, processing and benchmarks
into a [shared experiment](docs/validation/studio-v1/README.md) in 0.50.0.
Open **Examples → Alpha fades into theta** to inspect a one-minute sequence
of source changes and precisely timed artifacts. Duplicate the branch,
edit a clip in **Compose**, then use **Process** and **Compare** to measure
two pipelines on the same retained samples. Use **Save project** for all
branches and **Export** for the voltages and results.

**Phase 16** adds the [Processing lab](docs/validation/lab-v1/README.md)
in application 0.23.0. Open **Processing lab** for a blink and mains hum
example, or choose **Process mix** in the Source mixer. Compare the target,
contaminated signal, processed signal and error on one time axis. Try filters,
exclude ICA components or reject time intervals. Check how much neural activity
changed and how much interference remains.

**Phase 15** adds [eight artifact tracks](docs/validation/artifacts-v1/README.md)
in application 0.22.0. Open **Source mixer**, choose **Artifacts** and select
**Add to mix**. Inspect blinks, saccades, muscle bursts, ECG pickup, electrode
pops, drift, poor contact or mains hum. Compare the same EEG with and without
the added artifacts, jump to their events and export exact sample intervals.
Existing mixer presets open with all eight additions muted.

**Phase 14** adds the [Source mixer](docs/validation/mixer-v1/README.md)
in application 0.21.0. Start with any of six Reference presets. Isolate a
rhythm, change its frequency or gain and compare all 19 scalp traces against
the same unedited 30 seconds. Pick an electrode on the map to see its RMS
and spectrum. Save a replayable preset or export the mixed EEG as CSV.
The generator stays at 0.18.1.

**Phase 13** isolates the sources of night-to-night sigma changes in Pooled v9.
Across 64 fresh simulated pairs, removing slow spindle events raised frontal
rank stability from 0.643 to 0.973. Removing fast spindles alone gave 0.650.
[Explore the matched signals](docs/validation/sigma-v1/Sigma-Comparison.html)
or read the [methods and limitations](docs/validation/sigma-v1/README.md).
The experiment leaves the generator and the browser defaults unchanged.

**Phase 12** introduces [Pooled v9](docs/validation/pooled-v9/README.md), an
experimental N3 participant model. Across 64 new simulated pairs, frontal
rank stability rose from 0.090 in v8 to 0.517 in v9, below the 0.550 target.
Regional correlation increased from 0.510 to 0.843. Explore the
[offline two-night comparison](docs/validation/pooled-v9/Pooled-Comparison.html)
or generate a matched panel with the research command. The browser model
choices and Reference baseline are unchanged.

**Phase 11** adds [Python measurement and replay](docs/validation/research-v1/README.md).
Read the original EEG from a browser export or an epoch directory, reuse one
verified array and trace the results back to the exact signal and analysis
version. That phase used app 0.20.0 and generator 0.18.1.

**Application 0.20.0** adds **Fixed recording** alongside **Live preview**.
Generate one continuous recording, compare two high-pass cutoffs on exactly the
same samples and measure the effect on breathing-related voltage. Export the
paired samples, original 21-lead EEG and a replayable JSON report. See the
[Phase 10 experiment and independent checks](docs/validation/0.20.0/README.md).
The generator remains at **0.18.1**.

**Application 0.19.0** moved the scrolling preview and continuous recording to
independent background workers. A reference change on an existing five-minute
recording took a median 34 ms in the local Chrome test, down from 2.04 seconds.
The initial recording still took about two seconds. **Generator 0.18.1** and
the export format are unchanged. See the [Phase 9 measurements](docs/validation/0.19.0/README.md)
for matched comparisons, cache limits and deployment changes.

Version **0.18.1** keeps the same released signals and matches the Pz analysis
interval across model switches. New exports include file checksums. An
[offline experiment](docs/validation/0.18.1/Slow-Wave-Comparison.html) shows
how N3 waveform shape can change infra-slow power. See the
[Phase 8 results](docs/validation/0.18.1/README.md) for the controlled comparison,
experimental generator option and compatibility tests.

Version **0.18.0** introduced **Individual v8**, an experimental N3 model. A participant
can have different frontal and posterior sigma gains that persist across
recordings. Open the [interactive comparison](docs/validation/0.18.0/Individual-Comparison.html)
to see which differences persist across nights and what happens when the simulated
slow wave reverses. **Reference remains the default.** V8 brought posterior
variability closer to six new human pairs but lost much of v7's frontal rank
stability. See the [Phase 7 measurements and limitations](docs/validation/0.18.0/README.md).

Use Reference to reproduce the original scoring exercise. For experimental spectral
comparisons, [HMC v3](docs/validation/0.13.0/README.md) matches power better in the
Phase 3 N3 comparison but produces too few large slow waves. [HMC v4](docs/validation/0.14.0/README.md)
changes the slow-wave schedule. [Regional v5](docs/validation/0.15.0/README.md),
[Traveling v6](docs/validation/0.16.0/README.md), [Adaptive v7](docs/validation/0.17.0/README.md) and Individual v8
support a separate participant seed. All six experimental choices share
the same N1, N2 and REM model. All seven choices use Reference during wake.

The [Phase 1 results](docs/validation/0.12.0/README.md) cover alpha morphology, filter
boundaries, cardiac timing, infra-slow modulation, export integrity and scientific checks.
See [publication privacy](docs/PRIVACY.md) for data boundaries and safeguards.
See the [current status](docs/STATUS.md) and [stabilization report](docs/Stabilization-0.11.0.md)
for measured results and remaining limitations.

## Run the browser app

Requires **Node.js 22.12 or newer** and npm. Python and reference recordings are unnecessary
for running the app or exporting synthetic EEG. The required projection weights, parameter
registry, and calibration are committed in the repository.

```sh
git clone https://github.com/briantlord/eeg-state-simulator.git
cd eeg-state-simulator
npm ci
npm run dev
```

Open the local URL printed by Vite, normally `http://localhost:5173`.
To build and preview the static app:

```sh
npm run build
npx vite preview --host 127.0.0.1
```

Preview normally uses `http://127.0.0.1:4173`. The build first checks the saved calibration and
then writes `dist/`. Serve that directory over HTTP; opening `index.html` directly from disk
can fail because of browser module restrictions. Relative asset paths support hosting in a
subdirectory, including a GitHub Pages project path. The GitHub workflow runs verification;
publishing a site is a separate step.

For a single local HTML file, run `npm run standalone` after installing dependencies.
Open `prep/out/phase22/EEG-Simulator-1.1.0.html` directly in Chrome.
The standalone file embeds the application and its background workers.
Run `node tools/build/check-release.mjs` to check the same file against
six offline workflows. Use `#mixer`, `#inspect`, `#lab` or `#compare`
to open a specific workspace directly.

Include the hashed worker script when deploying the hosted build. All workers must be able to load
from the page's origin. See [Hosting](HOSTING.md) for the complete file list.

The production app generates and analyzes signals locally in the browser. It has no backend,
account requirement, or runtime request for recordings. Vite's development server additionally
provides development assets and live reload.

## What the app provides

| Area | Current behavior |
| --- | --- |
| Project | Save, open, rename, duplicate and switch branches. Undo and redo in-session edits. |
| Generate | Explore a rolling preview. Use its state, reference and seed to start a new Reference mix. |
| Fixed | Generate 120, 300 or 600 s. Compare two filter cutoffs on a common crop. Compatible 120 s Reference recordings transfer to Compose. |
| Compose | Edit 30, 60 or 120 s of continuous EEG. Schedule source gain, frequency and fades, place artifacts, add markers and export events. |
| Inspect | Examine referenced voltages, scalp projection, a lead or event and Welch spectra. |
| Process | Compare the target with the mixture, processed EEG and remaining error. Score filters, ICA exclusions and rejection. |
| Compare | Evaluate A and B on a shared sample mask. Measure source distortion, spectral recovery and event timing. Run seed and parameter sweeps. |
| Export | Save 19-lead samples, events, pipeline reports and paired comparison results. |
| States | Wake with eyes open (`wake_eo`), wake with eyes closed (`wake_ec`), N1 (`n1`), N2 (`n2`), N3 (`n3`), and REM (`rem`). Select one state at a time; changing state restarts the signal. |
| Sleep spectrum | Pause and switch between Reference, HMC v3, HMC v4, Regional v5, Traveling v6, Adaptive v7 and Individual v8 at a matched seed and playhead. Equivalent fits share one signal. A new N3 model can require replay to restore controller and filter history. |
| Participant | In N3 with Regional v5, Traveling v6, Adaptive v7 or Individual v8, enter an integer from 0 to 4294967295 or leave it blank for the prototype. The v8 prototype keeps its calibrated offsets. Hold that number fixed and change the recording seed for another realization. |
| EEG | 19 scalp channels plus generated A1/A2 mastoids, sampled at 256 Hz. The mixture includes aperiodic activity, state-dependent rhythms, graphoelements, and provisional cortical infra-slow activity. |
| Events | Spindles, K-complexes, and slow oscillations are marked at their injected times. These markers are generator truth, not detector output. |
| Respiration and ECG | Separate auxiliary lanes show breathing and cardiac activity. Natural/regular breathing and movement-artifact controls expose different mechanisms. Respiratory phase also drives cardiac timing and configured EEG modulation. |
| References | As generated, linked mastoid, contralateral mastoid, average, and a nearest-neighbor Laplacian. The selected reference affects the EEG trace and spectrum. |
| Filters | Adjustable high-pass/low-pass cutoffs and order, zero-phase or causal filtering, a raw overlay, and a Pz spectrum with the filter response. Choose Segment summary for retrospective analysis or Trace to playhead to stop the displayed interval at the cursor. |
| Transport and display | Pause, reset, scrub within the current segment, change the visible window and voltage scale, show mastoids/auxiliaries, and enable 50/60 Hz mains interference. EEG uses negative-up polarity. |
| Continuous full-band view | A separately generated 120, 300, or 600-second record: Fz voltage, a fixed 0.1 Hz high-pass comparison, and a spectrum. Cortical infra-slow voltage and source gain have separate switches. The comparison is available in zero-phase mode. Changing reference reuses the current recording. |

The default configuration enables natural respiration, respiratory movement/amplitude/exponent
modulation, respiratory event timing, and both cortical infra-slow mechanisms. Mains interference
is off. The browser and default exporter resolve these settings through the same release profile.

The scrolling display uses 90-second segments and a presentation-only correction at segment
boundaries. Use a continuous export or the continuous full-band view for analysis across long
durations. The full-band record is generated separately; it is not a recording of the scroll.
Its infra-slow switches also update the scrolling signal, while its high-pass comparison stays fixed.
The display carries filter state across segments and uses look-ahead in zero-phase mode.
The default 0.005 Hz high-pass needs about 575 seconds of actual context on each side.
The scroll labels the unsettled result as a preview and hides unsupported filtered power
below 0.1 Hz. The fixed 0.1 Hz full-band comparison excludes 28.73 seconds at each end.

Reproduction requires the same seed, state, duration, options, generator version, and platform.
A seed changes the random realization, not the template head anatomy. Historical complexity,
effective-rank, exponent, and filter-demo readouts are retained in
[archived markup](docs/archived-panels.html); they are not part of the current page.

## Export synthetic EEG

From the repository root:

```sh
npm run export -- --seed 20260728 --state n3 --epochs 10 --out prep/out/run_n3
```

For a simulated participant, use the following export or add the same model and
participant options to a batch command.

```bash
npm run export -- --seed 78601 --state n3 --epochs 10 --spectral-model individual-v8 --participant-seed 78501 --out prep/out/individual_78501
npm run export -- --seed 77501 --state n3 --epochs 10 --spectral-model adaptive-v7 --participant-seed 77401 --out prep/out/adaptive_77401
npm run export -- --seed 76501 --state n3 --epochs 10 --spectral-model traveling-v6 --participant-seed 76401 --out prep/out/traveling_76401
```

Python callers can use `prep.epochio.generate(..., spectral_model="individual-v8", participant_seed=78501)`.
Omit the participant option for the prototype and when using `hmc-v4` or `hmc-v3`.
Keep recipes in separate destinations. Both settings are part of the batch identity.

This generates **one continuous 300-second record**, then slices it into ten 30-second epochs.
Use a new or empty output directory. The exporter validates the staged record before
publishing it and refuses to mix it with existing files. Seeds must be unsigned 32-bit
integers. Standalone records are limited to 1,048,576 samples per channel.

```text
prep/out/run_n3/
  checksums.json         SHA-256 and byte length of each exported file
  manifest.json          version, seed, channels, resolved options, and input fingerprints
  events.json            complete event list with run-relative times
  physiology.json        detailed respiratory, cardiac, and infra-slow generator truth
  epoch_00000/
    signal.f64           channel-major float64, little-endian, microvolts
    signal.csv           optional human-readable copy
    sidecar.json         shape, timing, state, injected truth, and overlapping events
  epoch_00001/ ...
```

Signal files contain the 19 scalp channels and two mastoids **before display filtering and
re-referencing**. Respiration/ECG waveform lanes are not exported as additional signal columns;
their timing and mechanism truth are recorded in `physiology.json`. The Python harness reads
the binary signal. The standalone CLI includes CSV by default. Python generation
defaults to binary only, with `csv=True` for an additional inspection copy. The
default file-backed reader verifies the bytes it decodes and checks later
reads for changes. For repeated analysis, use `prep.epochio.load_recording(path)`
to retain an immutable snapshot. Each epoch is a view of the continuous EEG.

With the Python dependencies installed, the ten-epoch example above supports
the following checks. Choose a fresh output filename each time.

```sh
python -m prep.research measure prep/out/run_n3 --out prep/out/n3-measurement.json
python -m prep.research verify prep/out/run_n3 prep/out/n3-measurement.json
python -m prep.research replay
```

The first command computes eight paired-night endpoints for one 300 s run.
Verification repeats the calculation against the export. Replay recomputes
archived cohort summaries without a network connection or human EEG files.

The exporter accepts all six state IDs above. Independent overrides include
`--respiration-mode regular`, `--movement-artifact false`, `--amplitude-modulation false`,
`--chi-modulation false`, `--no-resp-event-coupling`, `--no-infraslow-cortical`,
`--no-infraslow-modulation`, and `--line-noise true --line-freq 50`.
`--profile isolated` disables respiratory movement, amplitude modulation, and exponent
modulation; its other released mechanisms remain enabled.

Epoch/physiology schema **9** embeds event-list schema **3**. It records the montage hash,
weighted infra-slow band powers, the cross term and the target modes. Each scheduled event has an ID,
signed per-channel weights, delays, peak-to-peak voltages and clipped sample bounds. The epoch
records the applied gain, which is zero when events are suppressed. The random `inclusionTag`
has no event-quality meaning. Regenerate older records to obtain realized event projections.
See the [scoring, configuration, and migration contract](docs/Scoring-Contract.md) for details.

## Generate large local datasets

Use the batch CLI to generate independent records in parallel, with binary-only signals,
SHA-256 completion receipts, reproducible seeds, resumable jobs, and storage admission limits:

```sh
npm run batch -- --out prep/out/datasets/pilot --records 6 --epochs 2 --workers 2 --max-gib 1
```

Add `--dry-run` to estimate a larger job, `--resume` to continue the same recipe, or `--verify`
to check every completed record. Each record is continuous internally; separate records are
independent. See [large local dataset generation](docs/Batch-Generation.md) for scaling,
resource limits, storage location, and Python reading examples.

## Model and evidence

Cortical components use spatial eigenmodes derived from an **fsaverage three-shell BEM forward
model**, with dipoles normal to the cortical surface and patches named in the Desikan–Killiany
atlas. These reduced weights are generated in Python and consumed as JSON by the runtime.
Respiratory electrode-motion artifact has a separate electrode-space topography. Anatomical
projection does not establish the correctness of source amplitudes, timing, or state differences;
many settings remain provisional in the [parameter ledger](docs/PARAMETERS.md).

See the [artifact checks](docs/validation/artifacts-v1/README.md), [mixer checks](docs/validation/mixer-v1/README.md), [0.20.0 validation](docs/validation/0.20.0/README.md), the [0.19.0 validation](docs/validation/0.19.0/README.md), the [0.18.1 validation](docs/validation/0.18.1/README.md), the [0.18.0 validation](docs/validation/0.18.0/README.md), the [0.17.0 validation](docs/validation/0.17.0/README.md), the [0.16.0 validation](docs/validation/0.16.0/README.md), the
[0.15.0 validation](docs/validation/0.15.0/README.md), the
[0.14.0 validation](docs/validation/0.14.0/README.md), the
[0.13.0 validation](docs/validation/0.13.0/README.md), the
[0.12.0 validation](docs/validation/0.12.0/README.md), the
[0.11.1 corrections](docs/validation/0.11.1/README.md) and the
[original cohort analysis](docs/validation/0.11.0/README.md).

| Evaluation | Result and scope |
| --- | --- |
| Individual v8 | Across 40 simulated pairs, frontal sigma rank stability fell from 0.802 to 0.125. On three human scalp recordings the sigma covariance distance increased 72.6% for simulated profiles. The multichannel reversal score changed in the expected direction in all ten simulations. |
| Processing in 1.1.0 | The [ICA stress test](docs/validation/release-v1/SCIENCE.md) reduced RMS error in 166 of 234 cases with inserted artifacts when it removed IC 1. The 234 cases reuse the same 18 underlying recordings. |
| Historical software verification | Application 1.0.0 passed 317 Node, 502 Python and 50 Chrome tests on Windows. All 94 projection entries and six offline workflows passed. |
| Traveling N3 | On six new ANPHY-Sleep nights, spatial summary error decreased by 13.2% versus v5 but sigma covariance error increased by 31.1%. In the paired-night study, neither model reproduced the stability of frontal sigma power. |
| Regional N3 | Delta log-power correlation dropped from 0.750 in v4 to 0.651 in v5. The median for three new people was 0.488. Across ten other nights, median detected waves per minute were 3.63, compared with 3.80 for v4 and 4.40 for v5. |
| Calibration and scoring | The saved full-precision SNR replays its fixture. TypeScript and SciPy agree on filtered samples within numerical tolerances and on occupancy for shared fixtures. This is an operational central-derivation slow-wave proxy, not expert sleep staging. |
| Event recovery | Corrected G3 median F1 is 0.549 at Cz. The earlier 0.569 excluded every fast spindle. G5 records 44% of evaluated N3 epochs meeting the proxy criterion, versus 0% for N2 and 3% for attenuated N3. Positive G3/G5 arms have no acceptance threshold. |
| State comparison | The Phase 2 HMC v3 fit lowered typical power error by 53-88% across stages on five previously reserved nights. The N3 uncertainty interval included zero. |
| Adaptive N3 | On four independent scalp recordings, v7 reduced full, delta and sigma covariance error by 35%, 36% and 73% versus v6. Simulated participants varied too much in sigma power, and the delay result depended on electrode choice. |
| N3 comparison | In the Phase 3 ten-minute simulations, the proxy qualified 62/160 Reference epochs, 0/160 HMC v3 and 28/160 HMC v4. Individual seed medians and pooled proportions are reported separately. |
| Spatial pilot | On the shared 19-electrode montage, median delta log-power correlation was 0.407 in three ANPHY-Sleep recordings and 0.692 in six v4 simulations. The model overstates how uniformly delta power changes across the scalp. |
| Respiratory coupling | The corrected fit reports less than 0.05% depth on a steady 10 Hz carrier in three natural-breathing controls. The released-strength exponent probe remains sensitive to other mechanisms in N2. G4 uses enlarged modulation. |

All gate arms with a pass/fail criterion passed in that snapshot. Positive G1a/G1b/G3/G5 arms
remain **record-only**: their measurements are retained without declaring a pass. Class **V**
means recovery by an external tool; class **C** means a repository-authored check; **U** denotes
no recovery check. Neither an external detector nor a passing internal check establishes
general EEG realism. Current CI results are available in [GitHub Actions](https://github.com/briantlord/eeg-state-simulator/actions/workflows/verify.yml).

HMC is a clinical referral cohort with four EEG derivations and recording artifacts. Scored wake
does not identify eye closure. The reserved comparison does not validate healthy full-montage
sleep covariance. Earlier EEGMAT wake measurements and historical rank results belong to the
[measurement history](docs/Tier0-Estimator-Probe.md).

Remaining work includes jointly fitting slow-wave timing, amplitude and spectral allocation, full-montage sleep covariance, event-quality
labels and interpretation of mixed-mechanism coupling. Automated hypnograms, state transitions
and a validated directed-connectivity measure are
not delivered. The [current status](docs/STATUS.md) separates these from implemented features.

## Development and verification

Use **Python 3.11 or 3.12** for the pinned scientific dependencies. Local stabilization used
3.11; CI is configured for Ubuntu, Node 22, and Python 3.12. Run commands from the repository root.

Windows PowerShell:

```powershell
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

macOS/Linux, with Python 3.12 installed:

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npx playwright install chromium
```

On Linux, use `npx playwright install --with-deps chromium` if browser system dependencies are
missing. Local Windows browser tests use installed Microsoft Edge. Keep the virtual environment
active for the Python commands below; npm's verification runner also detects `.venv311` and
`.venv`, preferring `.venv311` when both contain a working interpreter.

The projection check needs anatomical data and a derived lead field. Prepare fsaverage once:

```sh
python -c "from pathlib import Path; import mne; mne.datasets.fetch_fsaverage(subjects_dir=Path.home() / 'mne_data' / 'MNE-fsaverage-data')"
npm run verify
```

The first setup downloads approximately 1 GB of anatomy; the first verification derives the
lead field. Later runs verify the anatomy, sensor geometry, solver, package versions,
derivation code and cached array digest before reuse. Neither the anatomy nor `prep/leadfield/cache/` is
committed. A cached projection check is not a cold reproduction of the head model. Real EEG
recordings are not required by `npm run verify`.

Verification runs these 15 checks in order and stops on a failed command. A missing
dependency is not counted as a pass.

| Check | Purpose |
| --- | --- |
| Registry fixed point | Confirm generated machine values and parameter documentation match the source registry. |
| Projection fixed point | Re-derive and compare projection weights using the available lead field. |
| Calibration replay | Verify the current model fingerprint, gain and fixture occupancy. |
| Literal acceptance | Flag unregistered numerical literals in audited signal code. |
| Typecheck | Check application, exporter, tests, and maintained TypeScript research probes. |
| Production build | Compile the static browser app. |
| Core tests | Check generators, determinism, mechanism isolation, streaming, and release/calibration contracts. |
| Harness tests | Check exported data, scoring agreement, and scientific-analysis boundaries in Python. |
| Browser integration | Exercise controls, spectrum refresh, continuous overview, polarity, fixed recordings, downloads and replay. |
| Standalone release | Build the self-contained offline HTML file with its embedded worker. |
| Standalone regression | Exercise the network-disabled HTML artifact across six offline workflows. |
| Scientific controls | Check source gains, insert timing and level, references and pass-through. Characterize ICA across states and seeds. |
| Interoperability | Compare EDF+ and SET downloads against CSV, discrete events, source truth, pipeline reports and paired scores using MNE, SciPy and NumPy. |
| Gate ledger | Run seven positive arms and seven matched nulls; a missing arm prevents evaluation. |
| Desktop distribution | Assemble and checksum-verify the offline desktop ZIP bundle. |

Each validation invocation writes a separate report under `prep/out/report/runs/`.
Use the printed per-job path. Full release eligibility requires all scheduled arms and
at least six requested seeds. A successful subset reports PARTIAL. A one-seed
determinism test cannot check distinctness and returns INCOMPLETE. An explicit
`--work` retains a new subdirectory for that run. On Windows you can select
installed Chrome with `$env:EEGSIM_BROWSER_CHANNEL = "chrome"`.

### Useful commands after setup

```sh
npm run registry:emit      # after editing registry/parameters.yaml
npm run projection:emit    # after changing spatial-model inputs; requires Python/anatomy
npm run calibrate          # after model/calibration inputs change; writes and replays the artifact
npm run calibration:check  # read-only fingerprint and fixture replay
npm run test:browser       # browser regressions
```

Regenerate affected inputs before recalibrating. The exporter rejects stale calibration.
`npm run build` and `npm run standalone` check the saved calibration before bundling.
Edit [the source registry](registry/parameters.yaml) and run `npm run registry:emit`
to generate the full registry, the compact [runtime registry](gen/registry-runtime.json),
TypeScript declarations and [parameter ledger](docs/PARAMETERS.md).

## Reproduce the empirical comparisons

For the sleep spectra, follow the [Phase 2 protocol and commands](docs/validation/0.13.0/README.md).
The [Phase 3 procedure](docs/validation/0.14.0/README.md) covers N3 fitting, evaluation
and the independent 19-electrode spatial pilot. [Phase 4](docs/validation/0.15.0/README.md)
covers regional fitting and participant variation. [Phase 5](docs/validation/0.16.0/README.md)
adds covariance matrices, a slow-wave timing check and paired human nights.
[Phase 6](docs/validation/0.17.0/README.md) fits frequency-specific covariance and
sigma traits, then tests the direction of a delayed field under matched conditions.
[Phase 7](docs/validation/0.18.0/README.md) tests regional participant traits and
two multichannel measures of slow-wave direction. The archived results work offline.
The commands below retain the earlier v2 analysis for comparison.

These are optional research runs, separate from CI verification. With the Python environment
active, download the protocol's five reserved HMC nights and evaluate them:

```sh
python -m prep.reference.fetch_hmc_holdout
python -m prep.reference.t1m1_state_realism --cohort holdout
node --experimental-strip-types --no-warnings prep/reference/released_coupling.mts
```

The downloader verifies publisher SHA-256 checksums and stores recordings in the ignored
`prep/realdata/hmc_holdout/` directory. The comparison writes
`prep/out/state_realism_v2_holdout.json`; the coupling probe uses synthetic data only and writes
`prep/out/released_coupling.json`. Neither overwrites the committed evidence archive.

`--cohort development` requires all 19 protocol-listed nights in `prep/realdata/hmc/`, or a
directory supplied with `--cache`. The reserved downloader does not fetch this cohort.
The [frozen protocol](prep/fixtures/state_realism_protocol.json) specifies subjects, seeds,
and epoch counts. Real records are filtered continuously before stage selection; spectral
windows do not bridge unrelated epochs.

The 0.11.0 model was not tuned on the reserved results. If those results inform later model
choices, reserve a fresh cohort to evaluate that later version. These comparisons remain
record-only, without a general physiological-realism acceptance threshold.

## Repository guide

| Path | Purpose |
| --- | --- |
| `registry/`, `gen/` | Source parameter registry and generated runtime values/types. |
| `data/`, `prep/leadfield/` | Montage and projection weights, their Python producer and [release calibration](data/snr_calibration.json). |
| [data/models/](data/models/) | Frozen coefficients for HMC v3, HMC v4, Regional v5, Traveling v6, Adaptive v7 and Individual v8. |
| `src/core/` | Signal generators, release defaults, RNG, filters, and types. |
| `src/analysis/`, `src/render/`, `src/ui/` | Analysis functions, canvas rendering, and browser controls. |
| `src/io/`, `bin/` | Versioned export format, provenance, exporter, and calibration CLI. |
| `test/`, `prep/test_*.py`, `prep/gates/`, `prep/nulls/` | Software tests and paired validation arms. |
| `prep/reference/` | Research probes; older exploratory scripts may require local corpora or prior outputs. |
| `docs/validation/0.11.0/` | Retained numerical evidence, tool versions, and provenance. |
| `docs/validation/0.11.1/` | Corrected G3 results, respiratory controls and waveform checks. |
| `docs/validation/0.12.0/` | Phase 1 signal probes, gate results, synthetic replay and limitations. |
| `docs/validation/0.13.0/` | Phase 2 spectral calibration, paired validation, interactive comparison and event checks. |
| `docs/validation/0.20.0/` | Phase 10 high-pass experiment, replayable reports, independent SciPy check and validation. |
| `src/mixer/` | Source presets, layer capture and editing, trace controls and scalp map. |
| `src/mixer/artifacts/` | Artifact controls, recording-layer generators, deterministic timing and event export. |
| `src/studio/`, `src/lab/`, `src/compare/` | Branches, replay rules, signal processing, ICA and matched benchmarks. |
| `src/interchange/` | Experiment archives, EDF+ and EEGLAB SET writers, sample and event exports. |
| `docs/validation/release-v1/` | Current desktop guide, interchange scripts, independent checks and scientific results. |
| `docs/validation/studio-v1/` | Phases 17–20 experiment, timeline, benchmark and release checks. |
| `docs/validation/lab-v1/` | Phase 16 processing guide and independent offline score checks. |
| `docs/validation/artifacts-v1/` | Phase 15 guide and checks of standalone CSV exports. |
| `docs/validation/mixer-v1/` | Phase 14 guide and independent offline checks on exported EEG. |
| `docs/validation/sigma-v1/` | Phase 13 component removal, power accounting and interactive paired comparisons. |
| `docs/validation/pooled-v9/` | Phase 12 participant model, paired bootstrap results and offline comparison. |
| `docs/validation/0.19.0/` | Phase 9 production browser runs, paired reference timings, signal equality and full release checks. |
| `docs/validation/0.18.1/` | Phase 8 slow-wave experiment, compatibility, integrity and full validation coverage. |
| `docs/validation/0.18.0/` | Phase 7 participant gains, independent paired nights and slow-wave direction experiments. |
| `docs/validation/0.17.0/` | Phase 6 N3 covariance fitting, directional controls and participant sigma stability. |
| `docs/validation/0.16.0/` | Phase 5 N3 covariance, sigma modulation, source delays and repeatability on paired nights. |
| `docs/validation/0.15.0/` | Phase 4 regional N3, independent scalp maps, slow-wave checks and repeat recordings. |
| `docs/validation/0.14.0/` | Phase 3 N3 slow waves, reserved nights, matched runs and full-montage spatial pilot. |

Start with the [current status](docs/STATUS.md), [stabilization report](docs/Stabilization-0.11.0.md),
[scoring contract](docs/Scoring-Contract.md), and [parameter ledger](docs/PARAMETERS.md).
The [decisions](docs/DECISIONS.md), [measurement history](docs/Tier0-Estimator-Probe.md),
[build plan](docs/Build-Plan.md), and execution plans retain historical and proposed work;
they are not a current feature list.

## Attribution and license

- **Code:** [BSD-3-Clause](LICENSE).
- **Head model and atlas:** fsaverage, distributed through [MNE-Python](https://mne.tools)
  and derived from [FreeSurfer](https://surfer.nmr.mgh.harvard.edu/), with the Desikan–Killiany
  (`aparc`) parcellation. The committed projection is a reduced derivative; the lead field and
  anatomical files are not redistributed. Portions have been obtained under license from The
  General Hospital Corporation and are subject to the FreeSurfer Software License Agreement.
  Clinical applications are neither recommended nor advised. See [data attribution and terms](LICENSE-DATA.md).
- **Reference recordings:** PhysioNet [EEG During Mental Arithmetic Tasks](https://physionet.org/content/eegmat/)
  and [Haaglanden Medisch Centrum sleep staging database, version 1.1](https://doi.org/10.13026/t79q-fr32).
  Raw recordings are not redistributed. The evidence archive includes numerical summaries and
  public anonymized subject identifiers, with attribution in its [README](docs/validation/0.11.0/README.md).
- **External analysis tools:** [YASA](https://raphaelvallat.com/yasa/) for spindle detection and
  [specparam](https://specparam-tools.github.io/) for aperiodic fits. Dependency versions are
  pinned in [requirements.txt](requirements.txt).
