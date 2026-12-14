import argparse
import json
from decimal import Decimal
from pathlib import Path

from runner.plan import freeze_plan

from .screen import Result, compare


def paired_results(report: dict, baseline: str) -> dict:
    rows = []
    configs = set()
    candidates = set()
    for cell in report["cells"]:
        configs.add((cell["build"], cell["config"]))
        if cell["prompt"] != baseline:
            candidates.add(cell["prompt"])
        attempts = cell["attempts"]
        decision = next((a for a in attempts if a["accepted"] is not None), {})
        spend = None
        if attempts and all(a["spend_usd"] is not None for a in attempts):
            spend = sum(Decimal(str(a["spend_usd"])) for a in attempts)
        rows.append(Result(
            block=cell["block"], task=cell["task"], arm=cell["prompt"],
            accepted=cell["accepted"], seconds=cell["seconds_to_accept"] or 0,
            usd=spend, misses=tuple(decision.get("missed_checks", [])),
            track=report["track"], verifier=report["verifier"],
            host=report["host"], model=report["model"],
        ))
    if len(configs) != 1 or len(candidates) != 1:
        raise ValueError("Expected one prompt comparison on a single build and configuration")
    return compare(rows, baseline, candidates.pop())


def main():
    from runner.report import build_report

    parser = argparse.ArgumentParser(description="Summarize one paired Track A screening run")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("attempts", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    plan = freeze_plan(args.manifest)
    if plan["design"] != "paired" or plan["suite"]["track"] != "A":
        raise ValueError("Select a paired Track A experiment")
    result = build_report(plan, args.attempts)
    result["screening"] = paired_results(result, plan["baseline"]["prompt"])
    args.output.write_text(json.dumps(result, indent=2))
    print(json.dumps(result["screening"], indent=2))


if __name__ == "__main__":
    main()
