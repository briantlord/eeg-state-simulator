"""G3 in embryo: does YASA detect the spindles we injected, at the durations we injected?

Class V -- recovery by an external, independently authored, published tool. Tier 0 records
all-event agreement and sets no pass band; random tags are not event-quality labels.

The duration comparison is the point of running this now rather than later. `spindle_dur_min`
= 0.5 s is a DEFINITIONAL AASM criterion, and a filtered-noise carrier in an 11-16 Hz band has
an intrinsic beat of ~1/B = 0.2 s that fragments a long spindle into short detections. If that
were happening, F1 would look like a morphology failure while being nothing of the kind.
"""
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import numpy as np

from prep.epochio import generate
from prep import registry as R
from prep.gates.g3_spindles import (
    CHANNEL, EPOCHS, detect, injected_spindles, match_pairs, observed_interval,
)

FS = int(R.scalar_value('fs'))

with tempfile.TemporaryDirectory() as directory:
    run = generate(directory, seed=20260728, state='n2', epochs=EPOCHS)
    sig, ch = run.concatenated()
    injected_all = injected_spindles(run)
print(f"Scoring all {len(injected_all)} injected spindles")

detected = detect(sig[ch.index(CHANNEL)], FS)
if not detected:
    print("\nYASA detected NOTHING. Either the spindles are too weak, or the amplitude scale "
          "is wrong -- and harness section 7 says to fix the amplitude before touching "
          "morphology.")
    raise SystemExit(0)

print(f"YASA detected {len(detected)} spindles at {CHANNEL}")

print("All-event recovery; arbitrary event tags are not quality scores.")

# --- the duration check, which is why this runs now ------------------------------
inj_all = [observed_interval(e, FS, sig.shape[1]) for e in injected_all]
pairs = match_pairs(inj_all, detected).items()
if pairs:
    inj_d = np.array([inj_all[i][1] - inj_all[i][0] for i, _ in pairs])
    det_d = np.array([detected[j][1] - detected[j][0] for _, j in pairs])
    print("\nDURATION: INJECTED vs DETECTED  (matched pairs)")
    print(f"  pairs                  {len(pairs):6d}")
    print(f"  injected median        {np.median(inj_d):6.2f} s")
    print(f"  detected median        {np.median(det_d):6.2f} s")
    print(f"  ratio detected/injected{np.median(det_d)/np.median(inj_d):6.2f}")
    print(f"  AASM spindle_dur_min   {R.scalar_value('spindle_dur_min'):6.2f} s")
    print(f"  detections below min   {int(np.sum(det_d < R.scalar_value('spindle_dur_min'))):6d}"
          f" of {len(det_d)}")
