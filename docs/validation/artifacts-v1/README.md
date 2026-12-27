# Phase 15 | Artifact mixer

Application 0.22.0 · Reference generator 0.18.1 · Preset format `eeg-source-mixer-v2`

## Try it

1. Open **Source mixer**, then **Artifacts**. All eight additions start muted. Select **Blinks** and click **Add to mix**.
2. Jump to a red marker or use **Next event**. Compare Fp1 with O1. Select **Source** for the isolated blink waveform. Return to **Mix** to see it superimposed on the EEG.
3. Use **Bypass artifacts** to recover your current EEG edits without any of the eight added signals. Resume to restore the exact same events. **Original** always shows the unedited Reference preset. The original movement and sensor noise have their own **Recording** fader under **Sources**.
4. Try **Electrode pops** on A1 with a linked-mastoid reference. Change the reference to average, then contralateral mastoid. The physical fault stays at A1 while its visibility on the scalp changes.
5. Keep **Mix CSV**, **Events CSV** and **Save preset** together to preserve the samples, the injected events and the settings. Reopen a preset with **Open preset**.

The red marks show the selected artifact across the full 30 s recording.
The blue window tracks the visible interval. Click a mark or use the arrow,
Home and End keys. Muted artifacts can be previewed and carry a **Preview only**
label. The map and source trace show the chosen track after gain and reference.
Use **Lock scale** to keep the same map color scale. For large pulses, select
a larger µV/mm value to reduce overlap on the trace.

## Controls and interpretation

| Track | Controls and signal |
| --- | --- |
| Blinks | Peak, rate and width. Fast rise and slower recovery with largest deflection at Fp1 and Fp2. |
| Saccades | Peak, rate, hold and direction. Horizontal steps have opposite signs at F7 and F8. |
| Muscle · EMG | Burst RMS, rate, duration and lateral balance. Tapered noise from 20 to 96 Hz shares two carriers per temple. |
| ECG pickup | Peak, signed axis and delay. The existing cardiac waveform supplies the signal. One-sample markers follow the delayed R peaks. |
| Electrode pops | Electrode, rate, peak and decay. Signed steps taper to zero at three decay time constants. |
| Drift | Electrode, whole-epoch RMS and nominal frequency. Smooth, irregular low-frequency wander. |
| Poor contact | Electrode, rate, duration and RMS. Adds intermittent broadband noise and baseline shifts. Signal dropout is outside this model. |
| Mains hum | 50 or 60 Hz, nominal peak and second harmonic. Each raw lead has its own phase and gain. The extended spectrum reaches 125 Hz. |

Levels describe the raw field at unity gain. Each added component enters the
21 generated electrodes before the reference operator. For a single-electrode
effect, all other raw leads are unchanged. Referencing can attenuate, amplify,
spread or cancel an injected signal. A larger gain can push traces across lanes.
The controls and spatial templates are illustrative simulation parameters.
This release does not establish their prevalence or physiological accuracy.

The recording seed controls EEG and the cardiac waveform. The separate artifact
seed sets event times, directions, noise and interference. Changing it leaves
the EEG and ECG unchanged. The rate controls use one jittered event per time
slot, giving exactly half the per-minute rate in this 30 s window. Changing
width or level preserves onsets. Different tracks can overlap. In **Auto**
mode, neural spindles retain their original event generator.

## Export and replay

- **Mix CSV** contains 7,680 samples of the current referenced EEG at 256 Hz, including the effects of mute, solo and bypass. It has the same format as the [Phase 14 mixer](../mixer-v1/README.md).
- **Events CSV** describes the active artifact injections before referencing. The file lists the track, type, raw electrode or field, zero-based start and exclusive end, corresponding seconds, rate, state, both seeds, reference and gain. Continuous rows cover the entire window. ECG includes a continuous row and separate R markers. The event file makes no claim that a detector or viewer will see each event after referencing.
- **Save preset** stores all track settings, both seeds and bypass. An older v1 preset imports with the additional tracks muted. Reproduction across JavaScript engines may differ slightly. Keep exported samples when exact comparisons matter.

## Verification

Run `npm run standalone` followed by `node docs/validation/artifacts-v1/check-offline.mjs` from the project root. The check opens the embedded worker in Chrome offline and analyzes the exported CSV independently.

In Chrome 159.0.8154.58 on Windows, an edited eyes-closed recording with seed
20260728 and alpha set to 11.5 Hz gave these results.

| Check | Observed |
| --- | --- |
| Default blink train | Six events covered 462 samples. Every sample outside those spans matched the underlying recording exactly on all 19 leads. |
| Added blink field, linked mastoids | Whole-epoch RMS was 13.30 µV at Fp1 and 0.87 µV at O1. |
| 60 Hz mains with 25% second harmonic | Fp1 amplitude ratio at 120 versus 60 Hz was 25.00% before referencing and 13.42% with linked mastoids. The two frequency components combine differently across electrodes. |
| Eight additions together | Bypass restored the edited EEG byte for byte. Reopening the saved preset reproduced both exported files exactly, including all 55 annotation rows. |

Automated tests also cover the two mains frequencies, artifact stream
independence, mastoid propagation, silent and soloed tracks, old presets,
keyboard navigation, and a phone-width layout. The calibrated generator
and its registry are unchanged.
