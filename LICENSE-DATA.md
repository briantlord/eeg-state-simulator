# Third-party data and attribution

The BSD-3-Clause `LICENSE` covers the code in this repository. This file records attribution for
the anatomy-derived projection weights and the reference recordings used in evaluation. The
committed data artifacts are reduced projection weights and numerical validation summaries;
anatomical caches and raw recordings are not redistributed.

**This file is a statement of attribution and compliance, not legal advice.** If this project is
used commercially or redistributed as part of a product, read the FreeSurfer licence yourself.

## FreeSurfer / fsaverage

`data/projection_10_20.json` and `prep/leadfield/cache/*.npz` are computed from the **fsaverage**
template subject, distributed with [MNE-Python](https://mne.tools) and derived from
[FreeSurfer](https://surfer.nmr.mgh.harvard.edu/). fsaverage is a template brain built from a
combination of 40 MRI scans.

- `prep/leadfield/cache/fsaverage_leadfield.npz` — a three-shell BEM lead field, 21 electrodes ×
  20,484 cortical sources, with source coordinates.
- `prep/leadfield/cache/fsaverage_labels.npz` — Desikan–Killiany (`aparc`) label to source-index
  mapping.
- `data/projection_10_20.json` — reduced projection vectors over 21 electrodes for cortical
  rhythms, background, respiratory modulation, infra-slow sources, and coupling fixtures. It
  also includes a separately defined electrode-space movement-artifact vector. The cortical
  vectors are a heavy reduction of the lead field and do not permit reconstruction of the
  head model, the source space, or any anatomical image. The `.npz` files above are local caches,
  not committed artifacts.

The FreeSurfer licence grants the right to copy, modify and make derivative works, including for
commercial purposes, provided that the terms travel with any redistributed copy and that
attributions are preserved. As it requires:

> All or portions of this licensed product (such portions are the "Software") have been obtained
> under license from The General Hospital Corporation and are subject to the following terms and
> conditions.

The full FreeSurfer Software License Agreement is at
<https://surfer.nmr.mgh.harvard.edu/fswiki/FreeSurferSoftwareLicense> and applies to the
fsaverage-derived files listed above.

The licence also states that **clinical applications are neither recommended nor advised**, and
that any commercialisation is at the sole risk of the party undertaking it. Neither the names nor
the logos of MGH may be used to endorse or promote anything derived from this work.

For the parcellation used to define the cortical patches, cite Desikan et al. (2006), *An automated
labeling system for subdividing the human cerebral cortex on MRI scans into gyral based regions of
interest*, NeuroImage 31(3).

## Recordings — not redistributed

`prep/realdata/` is **gitignored**. Reference recordings come from PhysioNet's [EEG During Mental
Arithmetic Tasks](https://physionet.org/content/eegmat/) and the [Haaglanden Medisch Centrum sleep
staging database](https://physionet.org/content/hmc-sleep-staging/). No raw recording is committed.
The maintained [reserved-cohort downloader](prep/reference/fetch_hmc_holdout.py) fetches only
the five protocol-listed HMC nights and verifies the publisher's checksums; it does not fetch
the older development corpus.

[The 0.11.0 validation archive](docs/validation/0.11.0/README.md) contains numerical summaries,
including per-subject measurements, public anonymized recording identifiers, and input hashes.
Those HMC-derived summaries use Alvarez-Estevez and Rijsman (2022), *Haaglanden Medisch Centrum
sleep staging database*, [version 1.1](https://doi.org/10.13026/t79q-fr32), PhysioNet, CC BY 4.0.
The archive records the processing protocol and tool versions; it does not include EEG waveforms.

The [Phase 2](docs/validation/0.13.0/README.md) and [Phase 3](docs/validation/0.14.0/README.md)
summaries and fitted parameters also use HMC v1.1. Transformations include quality screening,
spectral estimates and slow-wave detection. The [new reserve](prep/reference/n3_reserve.py)
uses ten additional nights. See [Alvarez-Estevez and Rijsman, 2021](https://doi.org/10.1371/journal.pone.0256111)
and [Pollard et al., 2026](https://doi.org/10.1038/s44360-026-00096-z).

The independent spatial pilot uses Wei et al. (2024), [ANPHY-Sleep](https://doi.org/10.1038/s41597-024-03722-1),
[OSF dataset](https://doi.org/10.17605/OSF.IO/R26FH), CC0 1.0 Universal. It selects
artifact-screened N3 intervals, resamples the signals and summarizes 19 common scalp electrodes.
Only numeric descriptors, public recording labels and reproducibility metadata are included.
The [downloader](prep/reference/fetch_anphy.py) verifies original archive checksums locally.

[Phase 4](docs/validation/0.15.0/README.md) uses the same two sources and licenses.
It adds N3 spatial summaries from [six further ANPHY-Sleep recordings](prep/fixtures/regional_human_v1.json)
and four-derivation and slow-wave summaries from [ten additional HMC nights](prep/fixtures/regional_reserve_v1.json).
The fitted model includes regional variation estimated on the ANPHY-Sleep development
subset and amplitude variation estimated on HMC development recordings. Only derived
measurements, the model, public identifiers and provenance are distributed.

[Phase 5](docs/validation/0.16.0/README.md) adds screening and numerical summaries from
six additional ANPHY-Sleep recordings and ten additional HMC v1.1 nights under the same
licenses. The paired-night analysis uses the Sleep Cassette subset of
[Sleep-EDF Database Expanded v1.0.0](https://doi.org/10.13026/C2X676), PhysioNet,
under the [Open Data Commons Attribution License 1.0](https://opendatacommons.org/licenses/by/1-0/).
See [Kemp et al., 2000](https://ieeexplore.ieee.org/document/867928/) and
[Pollard et al., 2026](https://doi.org/10.1038/s44360-026-00096-z). The analysis selects
stage 3 and 4 epochs and derives band powers and two-night stability estimates.
Only public recording identifiers, provenance, timing and derived measurements are included.

[Phase 6](docs/validation/0.17.0/README.md) reuses the same sources and attributions.
ANPHY-Sleep provides the three original development recordings and four additional
scalp recordings. Sleep-EDF Expanded provides 40 additional paired participants
split by person. HMC provides ten further nights. The archive includes normalized
covariances, derived powers, timing summaries and fitted coefficients. The signed
fields combine the existing reduced fsaverage projections described above.

[Phase 7](docs/validation/0.18.0/README.md) uses the same datasets, licenses
and attributions. Sleep-EDF Expanded supplied 15 further paired participants,
six eligible for the primary analysis. The fit used the earlier development
measurements. HMC v1.1 supplied ten additional nights. The ANPHY-Sleep
[protocol](prep/fixtures/scalp_v8.json) covers the final three available
recordings. The archive stores derived measurements and model coefficients.
It excludes raw recordings and source archives.

## The lead field is not in this repository

`prep/leadfield/cache/fsaverage_leadfield.npz` and `fsaverage_labels.npz` were briefly committed,
so that the projection drift check in `npm run verify` would work on a clean checkout without a
~1 GB anatomical download. They have since been **removed from the entire history** with
`git filter-repo`, before this repository was ever pushed — `.gitignore` alone would not have been
enough, because ignoring a file that is already committed removes nothing.

So nothing here redistributes the lead field or any anatomical data. What is redistributed is
`data/projection_10_20.json`, the reduced derivative described above, with the attribution the
FreeSurfer licence requires embedded in the file itself.

To work on the projection locally, `prep/leadfield/make_projection.py` regenerates both cache
files on first run from MNE's fsaverage dataset:

```bash
python -c "import mne; mne.datasets.fetch_fsaverage()"   # once, ~1 GB
python -m prep.leadfield.make_projection
```

CI does the same, with `~/mne_data` restored from `actions/cache` so the download happens once.
