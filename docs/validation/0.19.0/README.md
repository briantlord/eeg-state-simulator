# Phase 9 | Browser performance and recording reuse

**Application 0.19.0 · Generator 0.18.1 · 13 December 2026**

Changing the EEG reference on an existing five-minute recording took **33.6 ms** in the median browser trial, down from **2,044.6 ms**. Creating the first recording still took about two seconds. During that interval the longest gap between frame callbacks fell from 2,160.4 ms to 17.5 ms.

[Before](browser-before.json) · [After](browser-after.json) · [Numerical comparison](reference-benchmark.json) · [Release validation](gates.json)

## What changed for the user

- The scrolling EEG and the continuous Fz comparison each have their own background worker. The controls remain available while the simulator generates a recording. Superseded results cannot overwrite the current selection.
- Changing reference reuses the continuous recording and updates both Fz plots. Changing a signal-generating setting, such as a seed or N3 participant, creates a fresh recording. Resizing redraws the existing plots.
- Pausing stops the display loop. Editing controls, scrubbing and resizing still repaint the affected views. Playback holds the last complete frame across an automatic segment boundary.
- A failed preview can be retried with **Reset**. For a failed continuous view, close and reopen the panel.

## Measurements

One paired production run used Windows x64, headless Chrome 159.0.8154.58, Node 25.5.0, a 1280 × 960 viewport and device scale 1. The two builds ran separately on the same computer. The benchmark waits for the requested plots and labels. A frame gap measures the interval between browser animation callbacks. It does not measure GPU presentation time.

| Operation | 0.18.1 | 0.19.0 |
| --- | ---: | ---: |
| First continuous Fz view, 300 s | 2,177.7 ms | 1,983.8 ms |
| Longest frame gap during first generation | 2,160.4 ms | 17.5 ms |
| Reference change, median of five | 2,044.6 ms | 33.6 ms |
| Longest frame gap during the five changes | 2,176.5 ms | 26.1 ms |
| First N2 switch from Adaptive v7 to Individual v8 at 285 s | 1,784.3 ms | 16.7 ms |
| N2 switch back to Adaptive v7 | 16.4 ms | 16.8 ms |
| Paused trace redraws over two seconds | 120 | 0 |

The continuous case used N3, Individual v8, participant 78501, recording seed 20260728 and linked mastoids. The five changes cycled through average, Laplacian, as-generated, contralateral and linked mastoids. One synthesis served all six displays and both resizes. Each Fz trace and spectrum matched the earlier build's image digest.

The N2 result applies to names that share the same fitted recipe. Switching between distinct N3 models may require replay. After editing the causal high-pass to 0.020 Hz, all three N2 spectra matched across both builds. Each used samples [82846, 92160) with forward-filter history starting at sample 46080. This is the segment summary. The separate trace-to-playhead view stops at the cursor.

The [Node benchmark](reference-benchmark.mjs) compared the actual 0.18.1 implementation with the new implementation over three trials and five references. Median rebuild time was 2,419.0 ms and median reuse time was 21.3 ms. All 15 paired comparisons were byte-identical across 19 raw scalp channels, both decimated overviews and the guarded full-rate Fz comparison. This timing excludes periodograms, worker messages and painting.

These are local observations. They do not establish a speed guarantee on other devices or a change in physiological validity.

## Recording identity and limits

[Recording identity](../../../src/ui/recording-key.ts) includes generator version, profile, sampling rate, sample count, state, seed, effective fitted model, applicable participant and released mechanisms. Reference and display settings are downstream. The six fitted options use one recipe in N1, N2 and REM. Wake uses Reference. N3 retains every model distinction, including participant zero versus a blank prototype.

The [preview engine](../../../src/ui/preview-engine.ts) keeps at most four streams and 96 MiB of retained typed-array storage. It evicts the least recently used entries first. It preserves controller state, filter history and zero-phase look-ahead. The [continuous worker](../../../src/ui/fullband-compute.ts) retains a single independently synthesized record. Its lead buffers occupy 13,104,000 bytes at 300 s and 26,208,000 bytes at 600 s. Only the two Fz overview traces and visible spectral bins travel back to the page. Cache limits exclude working memory, current UI snapshots, browser graphics and JavaScript object overhead.

Both independent workers use one script. The production build contains 623,117 bytes of JavaScript before compression, up from 354,077 bytes. The added download and worker memory are the costs of moving generation off the display thread. The continuous worker starts on demand. Serve all assets as described in [Hosting](../../../HOSTING.md).

The scroll still joins 90-second segments for presentation. Use the continuous view or an export for long-duration analyses. A shared seed does not make a short synthesis an exact crop of a longer synthesis.

## Verification

- All 14 [validation arms](gates.json) matched the [previous run](../0.18.1/gates.json), excluding job identifiers, timestamps and timing. Ten passed and four remain descriptive.
- The generator, analysis, export, batch, registry and calibration inputs are unchanged. A three-record Individual v8 batch generated with 0.18.1 (wake eyes closed, N2 and N3, participant 0, one epoch each) verified and resumed under 0.19.0 with zero records regenerated.
- Local checks covered all 299 registry entries, 94 projection entries, calibration replay, literal rules, TypeScript, the production build, 210 Node tests, 362 Python tests and 18 Chrome tests. A production smoke test under `/eeg/` confirmed both workers loaded from the same origin and playback crossed 90 seconds with no missing samples in the displayed window. Linux CI was not run.

## Reproduction

Use a trusted 0.18.1 source checkout with its own built `dist/` and a built 0.19.0 checkout. Run these commands from the latter. Substitute the actual paths. The benchmark programs print JSON to standard output. The last command checks the saved reports in this directory.

```sh
node --experimental-strip-types --no-warnings docs/validation/0.19.0/reference-benchmark.mjs PATH_TO_0.18.1
node docs/validation/0.19.0/browser-performance.mjs --baseline --dist PATH_TO_0.18.1/dist
node docs/validation/0.19.0/browser-performance.mjs
node docs/validation/0.19.0/compare-reports.mjs
```

Use the same Chrome build and host for paired measurements. Image hashes can differ with browser, fonts, platform and canvas backend. The numerical comparison checks the underlying floating-point arrays independently. For the full software and scientific checks, follow the [project verification instructions](../../../README.md).
