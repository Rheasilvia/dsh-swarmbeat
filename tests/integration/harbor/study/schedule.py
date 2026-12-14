import argparse
import json
import os
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from pathlib import Path

from runner.plan import freeze_plan
from runner.trial import run_trial

from .qualification import (
    archives_by_build,
    calibration_summary,
    read_calibration,
    replay_key,
    require_controls,
    require_eligible_evidence,
)


def blocks(plan, progress=None):
    if progress is not None:
        require_eligible_evidence(progress)
    groups = {}
    for index, row in enumerate(plan["trials"]):
        if plan["design"] == "single":
            task = progress[row["task"]] if progress is not None else None
            if task and task["status"] == "ready":
                continue
            if row["repetition"] != (task["attempted"] if task else 0) + 1:
                continue
        groups.setdefault(row["block"], []).append(index)
    return list(groups.values())


def validate_output(plan, root, *, resume=False):
    if not os.environ.get("DEEPSEEK_API_KEY", "").strip():
        raise ValueError("Missing DeepSeek controller credential")
    suite = plan["suite"]
    if plan["design"] == "single":
        if suite["track"] != "A" or suite["id"] != "development":
            raise ValueError("Expected a Track A development schedule")
        folder = root / "calibration"
    else:
        folder = root / ("pilot" if suite["id"] == "development" else suite["id"])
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
        description="Run one frozen live study schedule"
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
    run_schedule(plan, archives, folder, args.jobs, args.max_usd)


def write_difficulty(folder, progress):
    report = json.dumps(progress, indent=2)
    (folder / "difficulty.json").write_text(report)
    print(report, flush=True)


def run_schedule(plan, archives, folder, jobs, limit):
    calibration = plan["design"] == "single"
    progress = calibration_summary(plan, folder) if calibration else None
    groups = blocks(plan, progress)
    if calibration:
        expected = {task: row["attempted"] for task, row in progress.items()}
    active = {}
    with ProcessPoolExecutor(max_workers=jobs) as pool:
        while groups or active:
            while groups and len(active) < jobs:
                if any(future.done() for future in active):
                    break
                indexes = groups.pop(0)
                work = (plan, indexes, archives, folder, limit)
                active[pool.submit(execute_block, work)] = indexes
            done, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in done:
                future.result()
                indexes = active.pop(future)
                if calibration:
                    expected[plan["trials"][indexes[0]]["task"]] += 1
            if calibration:
                in_flight = {indexes[0] for indexes in active.values()}
                progress = calibration_summary(plan, folder, in_flight=in_flight)
                if any(
                    progress[task]["attempted"] != count
                    for task, count in expected.items()
                ):
                    raise ValueError("Missing or unexpected calibration evidence")
                groups = [
                    group
                    for group in blocks(plan, progress)
                    if group[0] not in in_flight
                ]
                if groups or active:
                    write_difficulty(folder, progress)
    if calibration:
        progress = read_calibration(plan, folder)
        write_difficulty(folder, progress)
        count = sum(task["attempted"] for task in progress.values())
        ready = sum(task["status"] == "ready" for task in progress.values())
        print(
            f"Calibration stopped after {count} attempts, {ready}/{len(progress)} tasks ready",
            flush=True,
        )


if __name__ == "__main__":
    main()
