import argparse
import json
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from runner.plan import freeze_plan
from runner.trial import run_trial

from .qualification import calibration_summary, require_controls


def blocks(plan):
    groups = {}
    for index, row in enumerate(plan["trials"]):
        groups.setdefault(row["block"], []).append(index)
    return list(groups.values())


def validate_output(plan, root):
    if not os.environ.get("DEEPSEEK_API_KEY", "").strip():
        raise ValueError("Missing DeepSeek controller credential")
    if plan["suite"]["id"] != "development" or plan["design"] not in {"single", "paired"}:
        raise ValueError("Expected a development baseline or paired schedule")
    folder = root / ("calibration" if plan["design"] == "single" else "pilot")
    if folder.exists():
        raise ValueError("Refusing to overwrite an existing schedule")
    return folder


def execute_block(work):
    plan, indexes, archive, folder, limit = work
    for index in indexes:
        attempt = run_trial(
            plan, index, archive, folder / str(index), live=True,
            ledger=folder.parent / "usage.sqlite", max_usd=limit,
        )
        print(index, attempt["trial_id"], attempt["driver_exit"], attempt["reward"], flush=True)
        if attempt["driver_exit"] in {"budget_aborted", "provider_error"}:
            raise ValueError("Paid schedule stopped by the controller")


def main():
    parser = argparse.ArgumentParser(description="Run one frozen live development schedule")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--live", required=True, action="store_true")
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--max-usd", type=float, default=15)
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    plan = freeze_plan(args.manifest)
    folder = validate_output(plan, args.output)
    require_controls(plan, args.archive, args.output)
    folder.mkdir(mode=0o700, parents=True)
    (folder / "plan.json").write_text(json.dumps(plan, indent=2))
    groups = blocks(plan)
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        for start in range(0, len(groups), args.jobs):
            work = [
                (plan, indexes, args.archive, folder, args.max_usd)
                for indexes in groups[start : start + args.jobs]
            ]
            list(pool.map(execute_block, work))
    if plan["design"] == "single":
        verdicts = calibration_summary(plan, folder)
        report = json.dumps(verdicts, indent=2)
        (folder / "difficulty.json").write_text(report)
        print(report)


if __name__ == "__main__":
    main()
