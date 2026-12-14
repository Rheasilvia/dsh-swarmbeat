import argparse
import json
import os
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from runner.billing import attempt_mode
from runner.plan import freeze_plan
from runner.trial import run_trial
from runner.wording import replay_signature

from .qualification import (
    archives_by_build,
    control_key,
    read_controls,
    validate_controls,
)
from .selfcheck import check_fixtures


def scripted(work):
    plan, index, archive, directory = work
    row = plan["trials"][index]
    output = directory / str(index)
    record = output / "attempt.json"
    if record.is_file():
        result = json.loads(record.read_text())
    else:
        result = run_trial(plan, index, archive, output)
    if (
        attempt_mode(result) != "scripted"
        or not result["valid"]
        or result["key"] != row["key"]
        or not result["finished"]
        or json.loads((output / "plan.json").read_text()) != plan
    ):
        raise ValueError(f"Invalid scripted replay at {output}")
    if (
        plan["suite"]["track"] == "A"
        and plan["suite"]["id"] not in {"smoke", "delegation", "fork-smoke"}
        and result["reward"] != 0
    ):
        raise ValueError(f"Verifier accepted incorrect output at {output}")
    prompt = plan["variants"]["prompt"][row["prompt"]]
    requests = json.loads((output / "capture.json").read_text())
    trace = replay_signature(result["receipt"], requests, prompt)
    print(
        index,
        row["task"],
        row["prompt"],
        result["trial_id"],
        result["reward"],
        flush=True,
    )
    return row["key"], trace


def replay(plan, archive, root, jobs):
    from runner.history import qualify_history

    archives = archives_by_build(
        plan, [archive] if isinstance(archive, Path) else archive
    )
    key = control_key(plan, next(iter(archives.values())))
    output = root / "controls" / key
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    passed = output / "passed.json"
    if passed.is_file():
        return read_controls(plan, key, passed)
    checks = check_fixtures(plan) if plan["suite"]["track"] == "A" else {}
    (output / "plan.json").write_text(json.dumps(plan, indent=2))
    history = {
        name: qualify_history(plan, path, output / "protocol" / name)
        for name, path in archives.items()
    }
    inputs = [
        (plan, i, archives[row["build"]], output)
        for i, row in enumerate(plan["trials"])
    ]
    with ProcessPoolExecutor(max_workers=jobs) as pool:
        signatures = dict(pool.map(scripted, inputs))
    record = {
        "control_key": key,
        "plan_id": plan["plan_id"],
        "history": history,
        "checks": checks,
        "trials": len(signatures),
        "signatures": signatures,
    }
    validate_controls(plan, key, record)
    passed.write_text(json.dumps(record, indent=2))
    return record


def main():
    os.environ.pop("DEEPSEEK_API_KEY", None)
    parser = argparse.ArgumentParser(description="Run offline scheduling controls")
    parser.add_argument("manifest", type=Path)
    parser.add_argument(
        "--archive",
        type=Path,
        action="append",
        required=True,
        help="Repeat once for each pinned build archive",
    )
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    plan = freeze_plan(args.manifest)
    report = replay(
        plan,
        [path.resolve() for path in args.archive],
        args.output.resolve(),
        args.jobs,
    )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
