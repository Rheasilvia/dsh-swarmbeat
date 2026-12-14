import argparse
import json
import os
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
from pathlib import Path

from runner.plan import freeze_plan
from runner.trial import run_trial
from runner.wording import replay_signature

from .qualification import control_key, verify_replay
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
    if not result["valid"] or result["key"] != row["key"] or not result["finished"]:
        raise ValueError(f"Invalid scripted replay at {output}")
    if plan["suite"]["id"] == "development" and result["reward"] != 0:
        raise ValueError(f"Verifier accepted incorrect output at {output}")
    prompt = plan["variants"]["prompt"][row["prompt"]]
    requests = json.loads((output / "capture.json").read_text())
    trace = replay_signature(result["receipt"], requests, prompt)
    print(index, row["task"], row["prompt"], result["trial_id"], result["reward"], flush=True)
    return row["key"], trace


def replay(plan, archive, root, jobs):
    from runner.history import qualify_history

    key = control_key(plan, archive)
    output = root / "controls" / key
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    passed = output / "passed.json"
    if passed.is_file():
        return json.loads(passed.read_text())
    if plan["suite"]["track"] != "A" or len(plan["variants"]["build"]) != 1:
        raise ValueError("This scheduling replay expects one Track A archive")
    checks = check_fixtures(plan)
    (output / "plan.json").write_text(json.dumps(plan, indent=2))
    history = qualify_history(plan, archive, output / "protocol")
    if (
        history.get("host") != plan["host"]
        or history.get("archive_sha256") != sha256(archive.read_bytes()).hexdigest()
        or not history.get("controls")
    ):
        raise ValueError("Missing fork qualification evidence")
    inputs = [(plan, i, archive, output) for i in range(len(plan["trials"]))]
    with ProcessPoolExecutor(max_workers=jobs) as pool:
        signatures = dict(pool.map(scripted, inputs))
    verify_replay(plan, signatures)
    record = {
        "control_key": key, "plan_id": plan["plan_id"], "history": history,
        "checks": checks, "trials": len(signatures),
    }
    passed.write_text(json.dumps(record, indent=2))
    return record


def main():
    os.environ.pop("DEEPSEEK_API_KEY", None)
    parser = argparse.ArgumentParser(description="Run offline scheduling controls")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=1)
    args = parser.parse_args()
    plan = freeze_plan(args.manifest)
    report = replay(plan, args.archive.resolve(), args.output.resolve(), args.jobs)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
