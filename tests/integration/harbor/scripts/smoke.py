import argparse
import json
import os
import re
import shutil
import tarfile
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import yaml

from runner.history import fixture_history
from runner.plan import freeze_plan
from runner.schema import ANCHOR_HOSTS, SUPPORTED_HOSTS
from runner.stage import FIXTURES, ROOT
from runner.trial import run_trial
from runner.wording import validate_wording
from study.qualification import control_key, require_controls
from study.replay import replay

from .smoke_checks import (
    check_artifacts,
    check_delivery,
    check_fork,
    check_isolation,
    check_outcome,
    reconcile,
)

HOSTS = ANCHOR_HOSTS


def plans(thinking=False, host=None):
    source = ROOT / "experiments/fork-smoke.yaml"
    selection = yaml.safe_load(source.read_text())
    resolved = []
    with TemporaryDirectory() as work:
        directory = Path(work)
        for folder in ("suites", "variants"):
            shutil.copytree(ROOT / folder, directory / folder)
        manifest = directory / "experiments" / source.name
        manifest.parent.mkdir()
        for selected in (host,) if host else HOSTS:
            selection.update(host=selected, thinking=thinking)
            manifest.write_text(yaml.safe_dump(selection))
            resolved.append(freeze_plan(manifest))
    return resolved


SHIPPED = re.compile(
    r"package/(?:LICENSE|package\.json|cordis\.patch\.yml|assets/icon\.svg"
    r"|(?:README|docs/DETAIL)(?:\.zh)?\.md"
    r"|locale/(?:(?:commands|tools)/)?(?:en|zh)\.json"
    r"|lib/(?:client|index|commands|tools)\.js(?:\.map)?"
    r"|lib/types/(?:client/index|index|commands|tools)\.d\.ts(?:\.map)?)"
)


def check_release(archive: Path):
    with tarfile.open(archive, "r:gz") as bundle:
        names = set()
        for item in bundle:
            if (
                not item.isfile()
                or not SHIPPED.fullmatch(item.name)
                or item.name in names
            ):
                raise ValueError("Unexpected file in release archive")
            names.add(item.name)
        if not {"package/lib/index.js", "package/package.json"} <= names:
            raise ValueError("Missing plugin in release archive")


def capacity_control(plan, archive, directory):
    key = plan["trials"][1]["key"]
    folder = directory / "capacity"
    if folder.exists():
        try:
            check_capacity(json.loads((folder / "attempt.json").read_text()), key)
            return
        except (FileNotFoundError, KeyError, TypeError, ValueError):
            folder.rename(directory / ("capacity-" + uuid4().hex))
    replies = json.loads((FIXTURES / "providers/smoke.json").read_text())
    replies["root"].insert(
        1,
        {
            "tool": "swarm",
            "args": {"action": "add", "name": "auditor", "brief": "Wait quietly."},
        },
    )
    script = directory / "capacity.json"
    script.write_text(json.dumps(replies))
    result = run_trial(plan, 1, archive, folder, script)
    check_capacity(result, key)


def check_capacity(result, key):
    receipt = result["receipt"]
    if (
        result["key"] != key
        or not result["valid"]
        or not result["finished"]
        or result["reward"] != 1
        or receipt["maxLiveWorkers"] != 1
        or not receipt["quotaRejected"]
        or receipt["members"] != ["coordinator", "reviewer"]
    ):
        raise ValueError("Second worker admission was not blocked by maxLiveWorkers")


def prepare(plan, archive, directory):
    record = replay(plan, archive, directory, 1)
    controls = directory / "controls" / record["control_key"]
    capacity_control(plan, archive, controls)
    print(plan["host"], record["control_key"], "qualified", flush=True)


def qualify(plan, archive, ledger):
    require_controls(plan, archive, ledger.parent)
    folder = ledger.parent / "controls" / control_key(plan, archive)
    check_capacity(
        json.loads((folder / "capacity/attempt.json").read_text()),
        plan["trials"][1]["key"],
    )
    qualified = json.loads((folder / "1/attempt.json").read_text())
    if not qualified["valid"] or qualified["key"] != plan["trials"][1]["key"]:
        raise ValueError("Missing edited replay for the exact smoke plan")
    requests = json.loads((folder / "1/capture.json").read_text())
    check_isolation(requests)
    observed = validate_wording(
        qualified["receipt"], requests, plan["variants"]["prompt"]["handoff"]
    )
    check_delivery(observed, qualified["wording"])
    return qualified["wording"]


def live(selected, archive, ledger, output, limit, credential):
    started = time.monotonic()
    references = [qualify(plan, archive, ledger) for plan in selected]
    prior = fixture_history(FIXTURES / "tasks/dev/delegation/fork-smoke")["prompt"]
    output.mkdir(mode=0o700, parents=True)
    summary = []
    for plan, reference in zip(selected, references, strict=True):
        if time.monotonic() - started + plan["timeouts"]["trial_seconds"] > 300:
            raise ValueError("Smoke deadline would be exceeded")
        folder = output / plan["host"]
        try:
            attempt = run_trial(
                plan, 1, archive, folder, live=True, ledger=ledger, max_usd=limit
            )
            requests = json.loads((folder / "capture.json").read_text())
            check_isolation(requests)
            outcome = check_outcome(plan["suite"]["id"], attempt)
            cost = reconcile(plan, attempt, requests)
            check_delivery(attempt["wording"], reference)
            check_fork(attempt, requests, prior)
            summary.append(
                {
                    "host": plan["host"],
                    "model": plan["model"],
                    "thinking": plan["thinking"],
                    "trial_id": attempt["trial_id"],
                    "calls": attempt["calls"],
                    "nano_usd": cost,
                    "elapsed_seconds": attempt["elapsed_seconds"],
                    **outcome,
                }
            )
            (output / "smoke.json").write_text(json.dumps(summary, indent=2))
        finally:
            check_artifacts(credential, output, ledger)
        print(json.dumps(summary[-1]), flush=True)


def main():
    parser = argparse.ArgumentParser(
        description="Check a packed release and fork smoke controls"
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--prepare", action="store_true", help="Run scripted Docker controls"
    )
    mode.add_argument(
        "--check-release", action="store_true", help="Inspect the archive offline"
    )
    mode.add_argument(
        "--live",
        action="store_true",
        help="Run all qualified anchor hosts with paid DeepSeek inference",
    )
    parser.add_argument("--output", type=Path, help="New directory for live attempts")
    parser.add_argument(
        "--max-usd", type=float, default=1, help="Shared ledger cap, at most 1 USD"
    )
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--ledger", type=Path)
    parser.add_argument("--host", choices=SUPPORTED_HOSTS, help="Target just one DSH host")
    parser.add_argument("--thinking", action="store_true")
    args = parser.parse_args()
    credential = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not args.live:
        os.environ.pop("DEEPSEEK_API_KEY", None)
    elif not credential:
        parser.error("Missing DeepSeek controller credential")
    elif not args.output:
        parser.error("--live requires --output")
    elif not 0 < args.max_usd <= 1:
        parser.error("Shared smoke budget must be positive and at most 1 USD")
    if not (args.prepare or args.check_release or args.live):
        print("No live smoke requested")
        return
    try:
        archive = args.archive.resolve()
        check_release(archive)
        if args.check_release:
            print("Release archive clean")
            return
        if not args.ledger:
            parser.error("--ledger is required")
        selected = plans(args.thinking, args.host)
        ledger = args.ledger.resolve()
        if args.live:
            live(
                selected,
                archive,
                ledger,
                args.output.resolve(),
                args.max_usd,
                credential,
            )
        else:
            for plan in selected:
                prepare(plan, archive, ledger.parent)
    except (ValueError, OSError, tarfile.TarError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
