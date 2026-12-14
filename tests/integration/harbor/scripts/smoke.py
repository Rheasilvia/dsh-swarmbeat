import argparse
import json
import os
import re
import shutil
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory

import yaml

from runner.plan import freeze_plan
from runner.stage import FIXTURES, ROOT
from runner.trial import run_trial
from study.replay import replay


def plans(thinking=False):
    source = ROOT / "experiments/fork-smoke.yaml"
    selection = yaml.safe_load(source.read_text())
    resolved = []
    with TemporaryDirectory() as work:
        directory = Path(work)
        for folder in ("suites", "variants"):
            shutil.copytree(ROOT / folder, directory / folder)
        manifest = directory / "experiments" / source.name
        manifest.parent.mkdir()
        for host in ("0.2.2-rc.5", "0.3.0-rc.1"):
            selection.update(host=host, thinking=thinking)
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
    result = run_trial(plan, 1, archive, directory / "capacity", script)
    receipt = result["receipt"]
    if (
        not result["valid"]
        or not result["finished"]
        or result["reward"] != 1
        or not receipt["quotaRejected"]
        or receipt["members"] != ["coordinator", "reviewer"]
    ):
        raise ValueError("Second worker admission was not blocked by maxLiveWorkers")


def prepare(plan, archive, directory):
    record = replay(plan, archive, directory, 1)
    controls = directory / "controls" / record["control_key"]
    capacity_control(plan, archive, controls)
    print(plan["host"], record["control_key"], "qualified", flush=True)


def main():
    os.environ.pop("DEEPSEEK_API_KEY", None)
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
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--ledger", type=Path)
    parser.add_argument("--thinking", action="store_true")
    args = parser.parse_args()
    if not (args.prepare or args.check_release):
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
        for plan in plans(args.thinking):
            prepare(plan, archive, args.ledger.resolve().parent)
    except (ValueError, OSError, tarfile.TarError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
