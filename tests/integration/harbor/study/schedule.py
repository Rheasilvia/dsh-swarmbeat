import argparse
import json
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from runner.plan import freeze_plan
from runner.trial import run_trial

from .qualification import (
    archives_by_build,
    calibration_summary,
    read_calibration,
    replay_key,
    require_controls,
)


def blocks(plan, progress=None):
    groups = {}
    for index, row in enumerate(plan["trials"]):
        if plan["design"] == "single":
            task = progress[row["task"]] if progress is not None else None
            if task and (task["out_of_order"] or task["invalid"] > task["timeouts"]):
                raise ValueError("Corrupt or incomplete calibration evidence")
            if task and task["status"] == "ready":
                continue
            if row["repetition"] != (task["attempted"] if task else 0) + 1:
                continue
        groups.setdefault(row["block"], []).append(index)
    return list(groups.values())


def validate_output(plan, root, *, resume=False):
    if not os.environ.get("DEEPSEEK_API_KEY", "").strip():
        raise ValueError("Missing DeepSeek controller credential")
    if plan["suite"]["track"] != "A" or plan["suite"]["id"] != "development":
        raise ValueError("Expected a Track A development schedule")
    folder = root / ("calibration" if plan["design"] == "single" else "pilot")
    if resume:
        if plan["design"] != "single":
            raise ValueError("Only calibration can resume")
        read_calibration(plan, folder)
    elif folder.exists():
        raise ValueError("Refusing to overwrite an existing schedule")
    return folder


def execute_block(work):
    plan, indexes, archives, folder, limit = work
    for index in indexes:
        archive = archives[plan["trials"][index]["build"]]
        attempt = run_trial(
            plan,
            index,
            archive,
            folder / str(index),
            live=True,
            ledger=folder.parent / "usage.sqlite",
            max_usd=limit,
        )
        print(
            index,
            attempt["trial_id"],
            attempt["driver_exit"],
            attempt["reward"],
            flush=True,
        )
        if attempt["driver_exit"] in {"budget_aborted", "provider_error"}:
            raise ValueError("Paid schedule stopped by the controller")


def main():
    parser = argparse.ArgumentParser(
        description="Run one frozen live development schedule"
    )
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--live", required=True, action="store_true")
    parser.add_argument(
        "--archive",
        required=True,
        type=Path,
        action="append",
        help="Repeat once for each pinned build archive",
    )
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--max-usd", type=float, default=15)
    parser.add_argument("--jobs", type=int, default=1)
    parser.add_argument(
        "--resume", action="store_true", help="Continue a verified calibration prefix"
    )
    args = parser.parse_args()
    plan = freeze_plan(args.manifest)
    folder = validate_output(plan, args.output, resume=args.resume)
    archives = archives_by_build(plan, args.archive)
    require_controls(plan, next(iter(archives.values())), args.output)
    if not args.resume:
        folder.mkdir(mode=0o700, parents=True)
        (folder / "plan.json").write_text(json.dumps(plan, indent=2))
        (folder / "replay_key.txt").write_text(replay_key(plan))
    progress = calibration_summary(plan, folder) if args.resume else None
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        while groups := blocks(plan, progress):
            for start in range(0, len(groups), args.jobs):
                work = [
                    (plan, indexes, archives, folder, args.max_usd)
                    for indexes in groups[start : start + args.jobs]
                ]
                list(pool.map(execute_block, work))
            if plan["design"] != "single":
                break
            progress = calibration_summary(plan, folder)
            report = json.dumps(progress, indent=2)
            (folder / "difficulty.json").write_text(report)
            print(report, flush=True)
    if progress:
        count = sum(task["attempted"] for task in progress.values())
        ready = sum(task["status"] == "ready" for task in progress.values())
        print(
            f"Calibration stopped after {count} attempts, {ready}/{len(progress)} tasks ready",
            flush=True,
        )


if __name__ == "__main__":
    main()
