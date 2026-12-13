"""Inspect or measure EEG exports and replay archived paired-night results offline.

    python -m prep.research inspect RUN
    python -m prep.research measure RUN --out measurement.json
    python -m prep.research verify RUN measurement.json
    python -m prep.research measure report.json --fixed-raw raw.f64
    python -m prep.research replay
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import epochio
from .fixed_recording import FixedRecording, load_fixed
from .measurements import digest, measure_repeat
from .research_replay import replay


def analyze(recording: epochio.Recording | FixedRecording, *, measure=True) -> dict:
    """Describe the verified source without including EEG samples or local paths."""
    if isinstance(recording, FixedRecording):
        channels, fs = recording.channels, recording.fs
        source = {"kind": "fixed", "recipe": recording.recipe,
                  "reportSha256": recording.report_sha256}
    else:
        manifest = recording.manifest
        channels, fs = manifest["channels"], manifest["fs"]
        source = {"kind": "epoch", "seed": recording.seed, "state": recording.epoch(0).state,
                  "configuration": manifest["configuration"], "provenance": manifest["provenance"]}
    source.update(generatorVersion=recording.generator_version, fs=fs)
    data = {"source": source, "signal": recording.digests}
    if measure:
        data.update(measure_repeat(recording.signal, channels, fs))
    return {**data, "recordSha256": digest(data)}


def report(path, *, fixed_raw=None, batch=False, measure=True):
    if batch and fixed_raw is not None:
        raise ValueError("Choose either a batch or a fixed recording")
    if batch:
        records = [analyze(r, measure=measure) for r in epochio.iter_batch(path, materialize=True)]
    else:
        rec = load_fixed(path, fixed_raw) if fixed_raw is not None else epochio.load_recording(path)
        records = [analyze(rec, measure=measure)]
    return {"schema": "eeg-research-v1", "mode": "measure" if measure else "inspect",
            "records": records}


def verify(path, saved, *, fixed_raw=None, batch=False):
    """Replay against independent source bytes, including versions, order and labels."""
    previous = json.loads(Path(saved).read_bytes(), object_pairs_hook=epochio._unique_object,
                          parse_constant=epochio._finite, parse_float=epochio._finite)
    if (not isinstance(previous, dict) or previous.get("schema") != "eeg-research-v1"
            or previous.get("mode") not in ("inspect", "measure")):
        raise ValueError("Unsupported research report")
    current = report(path, fixed_raw=fixed_raw, batch=batch, measure=previous["mode"] == "measure")
    if digest(current) != digest(previous):
        raise ValueError("Research report differs from the replayed source, versions or results")
    return {"verified": len(current["records"]), "reportSha256": digest(current)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = parser.add_subparsers(dest="action", required=True)
    for name, help_text in (
        ("inspect", "check both signal hashes and metadata for any supported duration"),
        ("measure", "calculate repeat-nights-v1 endpoints for a full 300 s recording"),
        ("verify", "compare a saved inspection or measurement to its source"),
        ("replay", "recompute published summaries using saved per-night measurements"),
    ):
        action = actions.add_parser(name, help=help_text)
        action.add_argument("--out", type=Path, help="create a new JSON file instead of printing")
        if name == "replay":
            action.add_argument("--waveforms", choices=("none", "first", "all"), default="none",
                                help="also regenerate the first synthetic record per arm, or every record")
            action.add_argument("--workers", type=int, default=1, help="concurrent generators (1-8)")
            continue
        action.add_argument("source", type=Path, help="export directory or fixed report.json")
        group = action.add_mutually_exclusive_group()
        group.add_argument("--fixed-raw", type=Path, help="matching fixed recording raw.f64")
        group.add_argument("--batch", action="store_true", help="analyze a complete dataset in index order")
        if name == "verify":
            action.add_argument("saved", type=Path, help="prior research report")
    args = parser.parse_args(argv)
    try:
        if args.out is not None and args.out.exists():
            raise ValueError(f"Output already exists: {args.out}")
        if args.action == "replay":
            result = replay(waveforms=args.waveforms, workers=args.workers)
        elif args.action == "verify":
            result = verify(args.source, args.saved, fixed_raw=args.fixed_raw, batch=args.batch)
        else:
            result = report(args.source, fixed_raw=args.fixed_raw, batch=args.batch,
                            measure=args.action == "measure")
        text = json.dumps(result, indent=2, allow_nan=False)
        if args.out is None:
            print(text)
        else:
            with args.out.open("x", encoding="ascii", newline="\n") as dest:
                dest.write(text + "\n")
    except (epochio.EpochIOError, ValueError, OSError, RecursionError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
