# EEG State Simulator · Studio

Application 0.50.0 · Reference generator 0.18.1 · Phases 17–20

Open `prep/out/phase20/EEG-Simulator-0.50.0.html` in Chrome. The file works
offline. All EEG, cardiac and respiration signals are synthetic.

## A first experiment

1. Select **Examples → Alpha fades into theta**. The timeline opens with a
   60 s recording. Alpha slows and fades at 20–25 s, theta rises, a blink
   starts at 32 s and a muscle burst at 35 s. A coupled source pair grows
   from 40 s and a pop affects F3 at 50 s.
2. Choose **Duplicate**. Rename the copy in the name field. Select a clip,
   drag it to another time or edit its parameters and choose **Apply**.
   Undo or change branches to retrieve the previous version.
3. In **Inspect**, choose Fp1 and jump to the blink. Compare the mix with
   the blink source, then examine its scalp projection and spectrum.
4. In **Process**, configure pipeline A. Try a 50 µV absolute limit. Observe
   the missing intervals and the fraction of simulated neural energy discarded.
5. In **Compare**, leave B unprocessed to isolate the effect of rejection.
   The error on shared samples should be equal. Set the sweep in B to
   **Rejection limit**, choose several values and run the benchmark.
6. **Save project** writes both branches. In **Export** save Signals CSV
   to retain the actual voltages, Events CSV for annotations, and Comparison
   JSON to keep the measured results. Reopen the project using **Open**.

See the [timeline guide](timeline.md) for automation and the
[comparison guide](comparison.md) for metric definitions and examples.

## Which recording is in use?

| Workspace | Relationship to the active branch |
| --- | --- |
| Generate | Explore a rolling preview. **Compose from preview** starts a new Reference recipe with this state, seed and reference. The preview playhead, display correction, filters and experimental models stay in the preview. |
| Fixed | Analyze a separate continuous recording. **Edit in Compose** is available for a matching 120 s Reference recording. It transfers the complete unfiltered signal and reference, independent of the measurement crop. Other models, lengths or mechanisms stay in Fixed and use its own report. |
| Compose | Set sources, artifacts, seeds, reference and timeline for the branch. Source edits retain filter choices. Edits affecting the recording clear fitted ICA exclusions. |
| Inspect | Examine the same recipe, scalp channels, source projections, spectra and events. Selecting a lead or track never edits the mix. |
| Process | Fit ICA, filter or reject intervals in A. Selecting a different example or file here loads that recording into the branch. |
| Compare | Apply both pipelines to the same recording and target. Change B here. Time ranges, band and source inspection are view controls. |
| Export | Download the active branch’s measurements and the full project’s settings. |

Use **Examples** or the workspace tabs to begin. Opening Process or Compare
first starts with the blink demonstration. After initialization, tab changes
preserve the branch. A project holds up to 12 branches. The active session
has 50 undo steps. Duplicate before experimenting, or restore a previous
edit with Ctrl/⌘+Z. Use Ctrl/⌘+Shift+Z to redo and Ctrl/⌘+S to save.
Alt+1 through Alt+7 switch workspaces. The Help button lists shortcuts.
The plot-size menu adjusts waveform height. Experimental sleep models
are under **Generate → Advanced sleep models**.

## Saving, replay and limits

The `eeg-studio-v1` project stores the active branch, all branch names,
the recording recipes with both seeds and clip boundaries, the common
target, both processing pipelines and the scalp maps of excluded ICA
components. Loading checks all branches and verifies the maps against
fresh fits before replacing the session. A malformed file leaves the current
project intact. **Open** also accepts earlier mixer presets and Phase 16
processing reports with compatible generator and ICA maps. Use the original
application and browser to reproduce floating-point calculations.

The project is a set of instructions. It does not store the undo stack,
preview or Fixed sessions, benchmark history or raw voltages. Save the
relevant files before closing. Raw Signals CSV contains sample and time,
two rejection flags and five groups of 19 referenced channels in µV. The
groups are neural only, underlying with the enabled Recording layer, full
mix, processed A and processed B. Missing outputs are blank. A and B
reports use their own retained times. Use the paired Comparison JSON to
judge A and B on common times. Rerun a benchmark after changing its settings.
The CSV button in Compare exports individual sweep results.

An experimental source or artifact is a defined perturbation of a model.
Recovery scores quantify its effect in this simulation. No new human
validation or individual-level model is implied.

## Acceptance checks

Run `npm run standalone` then `node tools/build/check-release.mjs`. The
second command checks one unchanged HTML file in network-disabled Chrome
or Chromium through five workflows. It replays archived fixed recordings
and verifies the source mixer, injected artifacts, processing and studio.
Set `EEGSIM_BROWSER_CHANNEL=chrome` for installed Chrome on other systems.
The full `npm run verify` also performs the engineering and scientific checks.

In Chrome 159.0.8154.58 on Windows, the studio check retained the exact
blink report through navigation and project reopening with IC 1 excluded.
The one-minute example produced 15,360 time points. All 291,840 mixed
lead-samples matched the mixer CSV. A separate calculation on the exported
columns reproduced both common-sample RMS errors and the rejected neural
energy. The 50 µV comparison kept 12,569 time points in common. Two seed
pairs and three thresholds produced six benchmark rows.

The application passed 302 Node, 502 Python and 47 Chrome tests. All 94
projection entries matched. The six-seed scientific harness ran 14 arms.
The ten thresholded arms passed. Positive G1a, G1b, G3 and G5 remain
descriptive. The generator and its calibration have not changed.

The fixed-recording bridge was tested against all 19 leads and all five
references. A separate Chrome test with N2, seed 442 and average reference
matched all 27,778 valid exported Fz samples at their original positions
in the 30,720-sample recording. The bridge declines incompatible inputs.
