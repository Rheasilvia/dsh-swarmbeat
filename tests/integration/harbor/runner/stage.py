import gzip
import json
import re
import shutil
import sys
import tarfile
import tomllib
from hashlib import sha256
from pathlib import Path

import tomli_w

from .plan import fixture_digest
from .schema import Config, LocalTask, Prompt

ROOT = Path(__file__).resolve().parents[1]
DSH = ROOT / "dsh"
FIXTURES = ROOT.parents[1] / "fixtures" / "harbor"


def host_digest(archive: Path) -> str:
    with tarfile.open(archive) as package:
        entries = [item for item in package if item.name == "package/lib/index.js"]
        if len(entries) != 1 or not entries[0].isfile():
            raise ValueError("Expected exactly one SwarmBeat host entry")
        return sha256(package.extractfile(entries[0]).read()).hexdigest()


def stage(plan: dict, row: dict, archive: Path, destination: Path) -> dict:
    if plan["suite"]["track"] != "A":
        raise ValueError("Expected Track A")
    task = LocalTask.model_validate(next(
        item for item in plan["suite"]["tasks"] if item["id"] == row["task"]
    ))
    fixture = FIXTURES / "tasks" / task.split / task.category / task.id
    if fixture_digest(fixture) != task.sha256 or row["task_sha256"] != task.sha256:
        raise ValueError("Task digest does not match plan")
    if plan["host"] not in ("0.2.2-rc.5", "0.3.0-rc.1"):
        raise ValueError("Unsupported DSH pin")
    host = plan["host"]
    options = Config.model_validate(plan["variants"]["config"][row["config"]])
    prompt = Prompt.model_validate(plan["variants"]["prompt"][row["prompt"]]).model_dump()
    if prompt["tools"] and plan["transport"] != "assembly+provider":
        raise ValueError("Tool edits require assembly+provider transport")

    environment = destination / "environment"
    shutil.copytree(fixture / "environment/workspace", environment / "workspace")
    shutil.copytree(fixture / "tests", destination / "tests")
    tests = destination / "tests"
    (tests / "test.sh").rename(tests / "check.sh")
    shutil.copyfile(ROOT / "runner/verify.sh", tests / "test.sh")
    shutil.copyfile(fixture / "instruction.md", destination / "instruction.md")
    shutil.copyfile(DSH / "Dockerfile", environment / "Dockerfile")
    (environment / "driver").mkdir()
    for path in DSH.iterdir():
        if path.suffix in (".sh", ".ts", ".mjs"):
            shutil.copyfile(path, environment / "driver" / path.name)
    package = {"private": True, "dependencies": {"@deepseek-ai/dsh": host}}
    (environment / "package.json").write_text(json.dumps(package, separators=(",", ":")) + "\n")
    lock = gzip.decompress((DSH / "locks" / f"{host}.yaml.gz").read_bytes())
    (environment / "pnpm-lock.yaml").write_bytes(lock)
    shutil.copyfile(archive, environment / "plugin.tgz")
    if sha256((environment / "plugin.tgz").read_bytes()).hexdigest() != plan["variants"]["build"][row["build"]]["archive_sha256"]:
        raise ValueError("Staged archive digest mismatch")
    if sys.platform == "linux":
        (environment / "docker-compose.yaml").write_text(
            'services:\n  harbor-docker-egress-control-sidecar:\n'
            '    extra_hosts: ["host.docker.internal:host-gateway"]\n'
        )
    task_config = tomllib.loads((fixture / "task.toml").read_text())
    task_config["environment"].update(
        **plan["resources"], network_mode="allowlist", allowed_hosts=["host.docker.internal"]
    )
    timeouts = plan["timeouts"]
    task_config["agent"]["timeout_sec"] = timeouts["trial_seconds"]
    artifacts = task_config["artifacts"]
    if "/tmp/workspace.patch" not in artifacts:
        raise ValueError("Missing workspace patch")
    reports = []
    for path in artifacts:
        if path == "/tmp/workspace.patch":
            continue
        if not re.fullmatch(r"/tmp/reports/[a-zA-Z0-9][a-zA-Z0-9._-]*", path):
            raise ValueError("Invalid report path")
        reports.append(Path(path).name)
    forbidden = task_config.get("metadata", {}).get("forbidden_paths", [])
    (tests / "forbidden").write_text("".join(path + "\n" for path in forbidden))
    (environment / "driver/reports").write_text("".join(name + "\n" for name in reports))
    (destination / "task.toml").write_text(tomli_w.dumps(task_config))
    return {
        "maxLiveWorkers": options.maxLiveWorkers,
        "prompt": prompt,
        "installedHost": host_digest(archive),
        "timeoutMs": timeouts["trial_seconds"] * 1000,
        "graceMs": timeouts["grace_seconds"] * 1000,
    }
