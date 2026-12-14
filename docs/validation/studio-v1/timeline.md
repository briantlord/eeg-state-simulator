# Phase 18 · Source and artifact timeline

[Studio guide](README.md)

Open **Compose** and expand **Timeline**. The recording, clips and markers
belong to the current experiment branch. Use **Duplicate** first to keep
a separate version. Choose the state and length before scheduling events.
A state change or **Reset mix** starts a fresh 30 s preset.

## Place a single blink

1. Choose **Wake (eyes closed)**, seed `20260728` and linked mastoids.
   Set **Recording** to **60 s**.
2. Choose **Blinks** under **Track**, enter **54** in **Cursor (s)** and
   select **+ Clip**. This unmutes the lane and replaces the automatic
   blink train with one placed blink.
3. Set **Units** to **Samples**. Verify a start of **13824**, duration
   **77**, fade **0** and both gains **1**. Select **Apply** after edits.
4. Place **+ Marker** at the same cursor position. Enter `Blink` as the
   marker name and select **Apply**. A marker labels one sample without
   altering the signal.
5. Inspect Fp1. Compare **Mix** with **Bypass artifacts** on and off.
   In this example only 77 samples change. Restore the blink before
   choosing **Process mix**.

To move an item, drag its body. Drag a clip edge to trim it. On a focused
item, Left and Right move one sample. Shift changes the step to one second.
Alt adjusts the end. Use **Selected item** and the numeric fields when
clips are too short to target. **Zoom** changes the display only.

## Program a source change

For a 60 s eyes-closed experiment, choose **Alpha** and create these
three adjacent clips. Enter times in seconds and set every fade to zero.
Use **Retune** to expose the frequency fields.

| Start | Duration | Gain in → out | From → to |
| ---: | ---: | ---: | ---: |
| 0 s | 20 s | 1 → 1 | 10 → 10 Hz |
| 20 s | 5 s | 1 → 0.25 | 10 → 12 Hz |
| 25 s | 35 s | 0.25 → 0.25 | 12 → 12 Hz |

Solo Alpha to inspect the change in the **Source** trace, then
clear the solo to compare the result in the full mixture. This schedules a
change in one simulated source. Other generators keep the selected state.
A whole-record spectrum averages over the transitions.

## Timing and signal rules

- **Length.** The mixer generates one continuous Reference recording at
  256 Hz. Changing length regenerates the entire recording. A shorter
  recording at the same seed can differ from a crop of the longer one.
  Move or delete any item that crosses the proposed end before shortening.
- **Lanes.** With no clips, a track follows its ordinary mixer settings.
  The first clip restricts that track to its clip intervals. Clips on
  different tracks can overlap. Adjacent clips on the same track may
  touch. Removing the last clip restores a full-length source or mutes
  the artifact. Mute, solo, bypass and the strip fader still apply.
- **Samples.** Start is included and end is excluded. Seconds round to the
  nearest sample. Discrete artifact clips require at least 26 samples,
  other clips at least two. A timeline supports 128 clips and 128 markers.
- **Gain.** Clip gain interpolates linearly across the interval and
  multiplies the strip fader. Fade adds a raised cosine taper to **both**
  edges, up to half the duration. Use a short fade into or out of silence
  to limit abrupt steps. Keep adjacent gains and frequencies aligned and
  disable their fades for a continuous ramp.
- **Frequency.** Alpha, beta, theta, delta and connectivity support ramps.
  Each ramp rotates the analytic signal of the track by the integrated
  difference from its dial frequency. Adjacent clips carry this phase
  shift forward. A gap resets it. The exact peak of a short, noisy or
  broadband projected signal can differ from its commanded center.
- **Artifacts.** A blink, saccade, muscle burst, electrode pop or contact
  fault uses one generated event per clip. Clip length determines its
  support. For a pop it spans three decay constants. ECG clips gate the
  original heartbeat waveform and retain R markers inside the intervals.
  Mains and drift clips gate the ongoing field. All edits precede the
  recording reference, so a fault at a mastoid can affect multiple leads.
- **Other sources.** Clips gate existing spindles and sleep events. A
  clip alone cannot create a spindle at an arbitrary onset. Infra-slow
  clips control additive voltage while the separate depth control
  continues to modulate its dependent rhythms.

## Export and verification

**Save project** keeps the branches. **Save preset** keeps the current
mixer recipe, including the optional timeline. **Mix CSV** contains
the 19 referenced channels in µV. Under **Artifacts**, **Events CSV**
lists active injections before referencing. For timeline recipes it also
includes active source clips, gain and frequency endpoints, fade in samples
and marker labels. A scheduled event can be attenuated or canceled by
the reference. Keep the recipe with the CSVs for context.

In a Node replay check, the blink example was repeated six seconds before
the end of each supported duration. After serializing the recipe, loading
it through the preset parser and rendering with a fresh mixer, every sample
on every channel and the complete event CSV matched at each duration.

| Length | Restored samples per lead | Blink start | Exclusive end | Changed Fp1 samples |
| ---: | ---: | ---: | ---: | ---: |
| 30 s | 7,680 | 6,144 | 6,221 | 77 |
| 60 s | 15,360 | 13,824 | 13,901 | 77 |
| 120 s | 30,720 | 29,184 | 29,261 | 77 |

Run `node --experimental-strip-types --test test/mixer-automation.test.ts`
for the automated checks. These cover the continuous 60 s Reference,
120 s edits to all eight artifacts, bypass, timing and ramp arithmetic,
malformed imports and event export. The tests verify simulator behavior.
They do not establish physiological accuracy.
