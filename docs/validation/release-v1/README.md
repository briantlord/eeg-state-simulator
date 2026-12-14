# EEG Simulator 1.0.0

**Start here.** Extract the desktop ZIP, then open `EEG-Simulator-1.0.0.html`
in desktop Chrome. It runs offline. The simulator generates 19 channels at
256 Hz so you can measure how processing changes EEG with known sources
and artifacts. It does not model an individual or establish clinical accuracy.

## First experiment

1. Choose **Examples → Alpha fades into theta**. The one-minute timeline
   contains seven clips and four markers. The blink at 32 s starts at
   sample 8,192 and ends just before 8,282.
2. **Duplicate** the branch and name the copy. In **Process**, set
   **Absolute limit** to 90 µV with the default 100 ms padding. A crossing
   on any lead rejects that time on every lead.
3. In **Compare**, leave B unprocessed. Choose **Jump to marker → Blink**.
   A has a gap while B continues. A keeps about 96.9% of the recording
   but loses about 7% of the neural energy. The errors on shared samples
   match because this edit only rejects intervals.
4. Download **Export → Experiment ZIP**. In a fresh session, use **Open**
   to select that file. After a verified replay, both editable branches,
   the active selection, timeline and pipeline settings return.
5. Try **Examples → Blinks + 60 Hz hum**. Compare the notch with unprocessed
   B. Fit ICA in Process and inspect a component before excluding it.
   Check neural change along with remaining error. Blindly removing IC 1
   damaged every clean control in the release checks.

**Save before closing.** There is no autosave. Generate is a rolling preview.
Fixed has its own recording. Use the transfer controls to start a mix in
Compose. Changing duration regenerates the entire recording. A new mix
clears ICA exclusions.

## Choose a file

| Choice | What you keep |
| --- | --- |
| Save project / Project JSON | Every branch, recipe, seed, reference, timeline, both pipelines and excluded ICA maps. Opening regenerates signals. |
| Experiment ZIP | Project JSON plus numerical data and results for the **active branch**. Export each branch separately to retain all recordings. |
| EDF+ | Continuous mixture before processing, annotations, per-lead 16-bit scales, reference suffixes and a synthetic date. |
| EEGLAB SET | Double-precision mixture in µV, labels, 2-D diagram coordinates and events in one MAT v5 file. |
| Signals CSV | One row per sample. Neural, underlying, mixed, A and B signals for all 19 leads, with two rejection flags. Blanks indicate rejected times. |
| Events CSV | Pre-reference artifact intervals, clips, gain ramps, fades and markers. Referencing can cancel or spread an artifact. |
| Pipeline A / B JSON | Settings, scores and ICA diagnostics for each pipeline on its own retained times. |
| Comparison JSON | Paired scores on common samples and the latest matching completed benchmark. Visit Compare before exporting. |

Open accepts an original experiment ZIP, a project, mixer preset or lab
report. The desktop ZIP contains the application. EDF and SET are exports
for other programs. The 1.0 editor accepts 0.50.0 projects and reports with
the same generator and matching ICA maps.

## Recover the original numbers

Keep the experiment ZIP intact. Extract a copy with a regular archive
utility to read the files without replaying them. The examples take about
23–100 MB each. The editor reads the original uncompressed simulator ZIP
format up to 192 MiB. Hosted sites need HTTPS or localhost for checksums.

- `manifest.json` identifies the app, generator, recording length, reference,
  channel order, active tracks and SHA-256 hashes. Checks detect accidental
  changes. They cannot authenticate the author.
- `signals.csv` stores round-trip decimals. Neural excludes the Recording
  track. Underlying adds that track if active. Mix adds the enabled artifacts.
- `sources/<track>.f64` holds each active contribution after gain, timeline
  edits and reference. Summing them recovers Mix to floating-point precision.
  `outputs/a.f64` and `outputs/b.f64` preserve the signals before rejection.
  All matrices are little-endian float64 µV, channel first, sample second.
- `events.json` preserves the original label text. Start samples are
  zero-based and ends are exclusive. R peaks and markers occupy one sample.
  Spindle starts are points. Events CSV escapes spreadsheet formula prefixes.
  Some readers give special meaning to `boundary`, `BAD` prefixes or `@@`
  followed by a channel name.
- `report-a.json` and `report-b.json` contain the original results. When
  present, `comparison.json` keeps the paired result and any completed sweep.
  Opening restores the experiment without rerunning the saved benchmark.

Open checks ZIP structure, CRCs, file list, sizes, hashes, versions and ICA
maps. It compares the active branch's regenerated recordings, tracks,
outputs, events and pipeline reports to the saved bytes. A failed replay
leaves the current project untouched. Extract the originals if version or
browser math differences prevent replay.

## MNE-Python and MATLAB

Put `read_experiment.py` next to your script in an environment with MNE,
SciPy and NumPy installed. The release check used Python 3.11, MNE 1.12.1,
SciPy 1.15.3 and NumPy 1.26.4.

```python
from read_experiment import read_experiment, read_layer

raw = read_experiment("experiment.zip")  # also accepts .set or .edf
mix_uv = raw.get_data(units="uV")
print(raw.ch_names, mix_uv.shape, raw.annotations)
alpha = read_layer("experiment.zip", "sources/alpha")  # if active
output_a = read_layer("experiment.zip", "outputs/a")
```

For exact indices, read `events.json` or round MNE onset seconds times the
sample rate. The example normalizes EDF lead labels and decodes reversible
SET escapes for characters outside the Basic Multilingual Plane. Keep the
saved reference when comparing samples. For an independent audit, keep
`check-export.py` beside the reader and run `python check-export.py experiment.zip`.

In MATLAB, start EEGLAB, add the folder containing `read_experiment.m` to
the path, then open the standalone SET or extracted `recording.set`.
Latencies count from one and durations are in samples. EEGLAB preferences
may convert the values to single precision. Use `load` for the original doubles.

```matlab
EEG = read_experiment('recording.set');
plot(EEG.times / 1000, EEG.data(1,:))
original = load('recording.set', '-mat');
mix_uV = original.EEG.data;
```

## Release checks and limits

The [scientific checks](SCIENCE.md) cover six states, five references,
eight artifact types and 252 ICA fits. Reference generator 0.18.1 is unchanged.
The desktop ZIP includes results under `verification/` and checksums in
`SHA256SUMS.txt`.

- Chrome ran six offline workflows. Four release experiments covered 30,
  60 and 120 seconds, including a control without events, fitted ICA,
  paired thresholds, a two-seed benchmark and spindle onsets.
- Across 1,167,360 lead-samples per format, MNE read EDF+ within every
  lead's half-step limit. Maximum error was below 0.002475 µV. SciPy and
  MATLAB R2024a's native MAT reader recovered every SET double exactly.
  Both formats preserved the 31 tested annotations at sample precision.
- MATLAB startup returned MathWorks error 5201 before EEGLAB's
  `pop_loadset` could run. The EEGLAB application workflow remains unverified.
- A fresh automated evaluator completed branch, rejection, export and restore
  tasks offline. No independent human usability study was conducted.

From the source checkout, run `npm run verify` with the development dependencies
and head model available. The final step builds the desktop ZIP under
`prep/out/phase22/`. Format and reader references include the
[EDF+ specification](https://www.edfplus.info/specs/edfplus.html),
[EEGLAB data structures](https://eeglab.org/tutorials/ConceptsGuide/Data_Structures.html),
[MNE EDF reader](https://mne.tools/stable/generated/mne.io.read_raw_edf.html)
and [MNE EEGLAB reader](https://mne.tools/stable/generated/mne.io.read_raw_eeglab.html).
