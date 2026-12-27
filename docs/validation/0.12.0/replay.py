"""Regenerate v2 synthetic records and reuse only the archived development statistics."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from prep.reference import t1m1_state_realism as s


def main():
    prior = s.ROOT / "docs/validation/0.11.0/state-realism-development.json"
    data = json.loads(prior.read_text(encoding="utf8"))
    protocol = json.loads(s.PROTOCOL_PATH.read_text(encoding="utf8"))
    if protocol != data["protocol"] or data["cohort"] != "development":
        raise ValueError("Reference and protocol disagree")
    generated = s.generated(protocol)
    report = {
        "reference": "0.11.0/state-realism-development.json",
        "reference_sha256": s.digest(prior),
        "protocol_sha256": s.digest(s.PROTOCOL_PATH),
        "generated": generated,
        "summary": s.summarize(data["real"], generated),
        "scope": "Generated cohort replay versus archived development summaries only. No fit or new holdout analysis.",
    }
    output = s.ROOT / "prep/out/replay.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, allow_nan=False, indent=2) + "\n", encoding="utf8")
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
