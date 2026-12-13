"""Can G4 fail?

A gate that cannot fail is not evidence, and G4 spent two decisions (D8, D12) in exactly that
state -- D12's third defect against D8 was that its null "carries ZERO information in either
direction." Passing on the first run is not reassurance; it is when the question gets sharper.

Three deliberate breakages, each aimed at a different arm, run through the gate's own
`depths()` so there is no second implementation to disagree with:

  1. Reverse the frequency labels in the selectivity comparison while retaining the same injection.

  2. INJECT NOTHING. chi modulation off. If detection still passes, it is measuring the noise
     floor's seed-to-seed structure rather than the injected line.

  3. INJECT AT THE SHIPPED DEPTH. chi_mod_depth = 0.15 rather than the fixture's 2.0. This one
     keeps the isolated fixture and changes only the depth. The released full-mixture
     on/off comparison is a separate experiment.
"""
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import numpy as np

from prep import registry as R
from prep.gates.g4_offfreq import depths, paired_sign_test
from prep.nulls.g4_offfreq import paired_effect
from prep.runner import rmtree_robust

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / 'prep' / 'out' / 'g4_falsify'

F1 = R.scalar_value('g4_f1')
F2 = R.scalar_value('g4_f2')
FREQS = [F1, F2, F2 - F1, F2 + F1]
N = int(R.scalar_value('g4_n_seeds'))
SEEDS = [1000 + i for i in range(N)]

print(f"G4 falsifiability: {N} paired seeds, f1 = {F1} Hz, f2 = {F2} Hz\n")

# The honest baseline: the gate as it runs, so the broken variants have something to be
# compared against rather than being asserted broken.
print("Running baseline (this is the gate as configured)...", flush=True)
base_obs = [depths(WORK / f'obs{s}', s, chi_mod=True, movement=True, freqs=FREQS) for s in SEEDS]
base_nul = [depths(WORK / f'nul{s}', s, chi_mod=False, movement=True, freqs=FREQS) for s in SEEDS]


def at(rows, f):
    return [row[str(f)] for row in rows]


def display(label, pair):
    k, n, p = pair
    print(f"{label:52} {k}/{n} non-ties, p={p:.4g}, {'PASS' if p < 0.05 else 'FAIL'}")


display("Baseline detection", paired_sign_test(at(base_obs, F1), at(base_nul, F1)))
display("Baseline selectivity", paired_sign_test(at(base_obs, F1), at(base_obs, F2)))
display("Reversed frequency labels", paired_sign_test(at(base_obs, F2), at(base_obs, F1)))
display("Depth-zero control compared to itself", paired_sign_test(at(base_nul, F1), at(base_nul, F1)))

shipped = R.provisional_value('chi_mod_depth')


def at_depth(seed: int, tag: str, depth: float) -> dict:
    """Same export as the gate, at an overridden modulation depth."""
    out = WORK / f'{tag}{seed}'
    rmtree_robust(out)
    n_epochs = int(round(R.scalar_value('g4_record_length') / R.scalar_value('epoch_display')))
    subprocess.run([
        'node', '--experimental-strip-types', '--no-warnings',
        str(ROOT / 'bin' / 'eegsim-export.mts'), '--profile', 'isolated',
        '--seed', str(seed), '--state', 'n3', '--epochs', str(n_epochs), '--out', str(out),
        '--movement-artifact', 'true', '--amplitude-modulation', 'false',
        '--chi-modulation', 'true', '--chi-mod-depth', str(depth),
        '--resp-rate', str(F2 * 60.0), '--independent-chi-mod-freq', str(F1),
    ], cwd=ROOT, capture_output=True, check=True)
    p = subprocess.run([
        'node', '--experimental-strip-types', '--no-warnings',
        str(ROOT / 'bin' / 'eegsim-chi.mts'), '--run', str(out),
        '--channel', 'Fz', '--reference', 'linked-mastoid',
        '--freqs', ','.join(str(f) for f in FREQS),
    ], cwd=ROOT, capture_output=True, text=True, check=True)
    return json.loads(p.stdout)['depths']


ship = [at_depth(s, 'sh', shipped) for s in SEEDS]
display(f"Isolated fixture at released depth {shipped:g}", paired_sign_test(at(ship, F1), at(base_nul, F1)))
print("A comparison passes when the observed ordering gives one-sided p < 0.05.")

# Test whether the null can flag an amplitude change at the respiratory frequency.
# Keep the isolated fixture throughout and switch the amplitude mechanism separately.
print("Sweeping the amplitude mechanism in the leakage control", flush=True)
DEPTHS = [0.0, 0.35, 0.7, 1.2, 2.0]
FLOOR = R.scalar_value('chi_est_mdd_resp')
N_EPOCHS = int(round(R.scalar_value('g4_record_length') / R.scalar_value('epoch_display')))


def _leak_run(seed: int, tag: str, amp_depth: float | None) -> dict:
    """One export/estimate pair. `amp_depth` None disables mechanism (c)-amplitude entirely."""
    out = WORK / f'{tag}{seed}'
    rmtree_robust(out)
    cmd = [
        'node', '--experimental-strip-types', '--no-warnings',
        str(ROOT / 'bin' / 'eegsim-export.mts'), '--profile', 'isolated',
        '--seed', str(seed), '--state', 'n3', '--epochs', str(N_EPOCHS), '--out', str(out),
        '--movement-artifact', 'true',
        '--amplitude-modulation', 'false' if amp_depth is None else 'true',
        '--chi-modulation', 'true',
        '--chi-mod-depth', str(R.scalar_value('g4_fixture_chi_mod_depth')),
        '--resp-rate', str(F2 * 60.0), '--independent-chi-mod-freq', str(F1),
    ]
    if amp_depth is not None:
        cmd += ['--resp-amp-mod-depth', str(amp_depth)]
    subprocess.run(cmd, cwd=ROOT, capture_output=True, check=True)
    r = subprocess.run([
        'node', '--experimental-strip-types', '--no-warnings',
        str(ROOT / 'bin' / 'eegsim-chi.mts'), '--run', str(out),
        '--channel', 'Fz', '--reference', 'linked-mastoid',
        '--freqs', ','.join(str(f) for f in FREQS),
    ], cwd=ROOT, capture_output=True, text=True, check=True)
    return json.loads(r.stdout)['depths']


print("\n  Building the null arm (mechanism (c)-amplitude off)...", flush=True)
arm_null = [_leak_run(sd, 'k0', None) for sd in SEEDS]
u = np.array([r[str(F2)] for r in arm_null])

print(f"\n  {'amp depth':>10} {'f2 obs':>9} {'f2 null':>9} {'median |diff|':>12} "
      f"{'k/n':>7} {'p':>9} {'reports leakage':>17}")
print("  " + "-" * 80)

rows4 = []
for d in DEPTHS:
    obs = [_leak_run(sd, f'k{d}', d if d > 0 else None) for sd in SEEDS]
    o = np.array([r[str(F2)] for r in obs])
    leak = paired_effect(o, u)
    # Tie-aware: at depth 0 the two arms are bit-identical, and counting 12 ties as 0/12 read
    # as "highly significant" (p = 0.000488) before this was fixed.
    k, n_eff, pv = paired_sign_test(o, u, two_sided=True)
    caught = (pv < 0.05) and (leak > FLOOR)
    rows4.append((d, leak, k, pv, caught))
    print(f"  {d:10.2f} {np.median(o):9.4f} {np.median(u):9.4f} {leak:12.4f} "
          f"{k:4d}/{n_eff:<2d} {pv:9.3g} {'YES' if caught else 'no':>17}")

registered = R.provisional_value('resp_amp_mod_depth')
caught_any = [r for r in rows4 if r[4]]

print(f"Depth floor {FLOOR:.3f}. Registered amplitude depth {registered:g}.")
if rows4[0][1] != 0.0 or rows4[0][4]:
    raise RuntimeError("The zero-depth matched control differs from itself")
if caught_any:
    depth, effect = caught_any[0][:2]
    print(f"First flagged tested depth {depth:g}, median absolute depth difference {effect:.4f}.")
else:
    print("No tested depth triggered the registered rule.")
