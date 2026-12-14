import argparse
import json
from decimal import Decimal
from pathlib import Path

from runner.plan import freeze_plan

from .screen import Result, compare


def paired_results(report: dict, baseline: str, axis: str = "prompt") -> dict:
    if axis not in ("prompt", "build", "config"):
        raise ValueError(f"Unsupported paired comparison axis: {axis}")
    fixed_axes = tuple(name for name in ("prompt", "build", "config") if name != axis)
    rows = []
    fixed = set()
    candidates = set()
    for cell in report["cells"]:
        fixed.add(tuple(cell[name] for name in fixed_axes))
        arm = cell[axis]
        if arm != baseline:
            candidates.add(arm)
        attempts = cell["attempts"]
        decision = next((a for a in attempts if a["accepted"] is not None), {})
        spend = None
        if attempts and all(a["spend_usd"] is not None for a in attempts):
            spend = sum(Decimal(str(a["spend_usd"])) for a in attempts)
        rows.append(
            Result(
                block=cell["block"],
                task=cell["task"],
                arm=arm,
                accepted=cell["accepted"],
                seconds=cell["seconds_to_accept"] or 0,
                usd=spend,
                misses=tuple(decision.get("missed_checks", [])),
                track=report["track"],
                verifier=report["verifier"],
                host=report["host"],
                model=report["model"],
                category=cell.get("category"),
                checks_passed=decision.get("checks_passed", 0),
                checks_total=decision.get("checks_total", 0),
            )
        )
    if len(fixed) != 1 or len(candidates) != 1:
        raise ValueError(
            f"Expected one {axis} comparison with the other axes fixed"
        )
    return compare(rows, baseline, candidates.pop())


def main():
    from runner.report import build_report

    parser = argparse.ArgumentParser(
        description="Summarize one paired Harbor screening run"
    )
    parser.add_argument("manifest", type=Path)
    parser.add_argument("attempts", type=Path, nargs="+")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    plan = freeze_plan(args.manifest)
    if plan["design"] != "paired":
        raise ValueError("Select a paired experiment")
    varying = [
        axis
        for axis in ("prompt", "build", "config")
        if len(plan["variants"][axis]) > 1
    ]
    if len(varying) != 1:
        raise ValueError("Expected one varying axis in a paired experiment")
    axis = varying[0]
    result = build_report(plan, args.attempts)
    result["screening"] = paired_results(result, plan["baseline"][axis], axis=axis)
    args.output.write_text(json.dumps(result, indent=2))
    print(json.dumps(result["screening"], indent=2))


if __name__ == "__main__":
    main()
