import gzip
import json
import re
import shutil
import sys
import tarfile
import tomllib
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import tomli_w

from .history import fixture_history
from .overlay import overlay_image, pinned_base
from .plan import fixture_digest
from .schema import SUPPORTED_HOSTS, Config, ExternalSuite, LocalSuite, Prompt

ROOT = Path(__file__).resolve().parents[1]
DSH = ROOT / "dsh"
FIXTURES = ROOT.parents[1] / "fixtures" / "harbor"
HUB = ROOT.parents[2] / ".scratch/harbor/hub"


def host_digest(archive: Path) -> str:
    with tarfile.open(archive) as package:
        entries = [item for item in package if item.name == "package/lib/index.js"]
        if len(entries) != 1 or not entries[0].isfile():
            raise ValueError("Expected exactly one SwarmBeat host entry")
        return sha256(package.extractfile(entries[0]).read()).hexdigest()


def stage(
    plan: dict, row: dict, archive: Path, destination: Path, *, hub: Path = HUB
) -> dict:
    locked = {key: value for key, value in plan["suite"].items() if key != "id"}
    if locked["track"] == "B":
        suite = ExternalSuite.model_validate(locked)
        task = next(task for task in suite.tasks if task.id == row["task"])
        fixture = hub / suite.dataset / task.id
    else:
        suite = LocalSuite.model_validate(locked)
        task = next(task for task in suite.tasks if task.id == row["task"])
        fixture = FIXTURES / "tasks" / task.split / task.category / task.id
    if fixture_digest(fixture) != task.sha256 or row["task_sha256"] != task.sha256:
        raise ValueError("Task digest does not match plan")
    task_config = tomllib.loads((fixture / "task.toml").read_text())
    verifier = task_config.get("verifier", {})
    for section in (
        task_config["environment"],
        verifier,
        verifier.get("environment", {}),
    ):
        for key, value in section.get("env", {}).items():
            if key == "DEEPSEEK_API_KEY" or "${" in value:
                raise ValueError("Task cannot import the controller environment")
    default = "separate" if "environment" in verifier else "shared"
    if verifier.get("environment_mode", default) != suite.verifier:
        raise ValueError("Task verifier mode differs from the lock")
    if isinstance(suite, ExternalSuite):
        base_image = pinned_base(
            task_config["environment"].get("docker_image", ""), task.base_image_digest
        )
    if plan["host"] not in SUPPORTED_HOSTS:
        raise ValueError("Unsupported DSH pin")
    host = plan["host"]
    options = Config.model_validate(plan["variants"]["config"][row["config"]])
    prompt = Prompt.model_validate(
        plan["variants"]["prompt"][row["prompt"]]
    ).model_dump()
    if prompt["tools"] and plan["transport"] != "assembly+provider":
        raise ValueError("Tool edits require assembly+provider transport")

    archive_sha256 = plan["variants"]["build"][row["build"]]["archive_sha256"]
    environment = destination / "environment"
    environment.mkdir(parents=True)
    shutil.copytree(fixture / "tests", destination / "tests")
    shutil.copyfile(fixture / "instruction.md", destination / "instruction.md")
    if isinstance(suite, ExternalSuite):
        with TemporaryDirectory() as work:
            context = Path(work)
            installed = runtime(context, host, archive, archive_sha256, "overlay")
            task_config["environment"]["docker_image"] = overlay_image(
                context, base_image, host, archive_sha256
            )
    else:
        installed = runtime(environment, host, archive, archive_sha256, "local")
        local_workspace(fixture, destination, task_config)
    if sys.platform == "linux":
        (environment / "docker-compose.yaml").write_text(
            "services:\n  harbor-docker-egress-control-sidecar:\n"
            '    extra_hosts: ["host.docker.internal:host-gateway"]\n'
        )
    task_config["environment"].pop("allow_internet", None)
    task_config["environment"].update(
        **plan["resources"],
        network_mode="allowlist",
        allowed_hosts=["host.docker.internal"],
    )
    timeouts = plan["timeouts"]
    task_config.setdefault("agent", {}).update(
        timeout_sec=timeouts["trial_seconds"],
        network_mode="allowlist",
        allowed_hosts=["host.docker.internal"],
    )
    (destination / "task.toml").write_text(tomli_w.dumps(task_config))
    return {
        **({"history": fixture_history(fixture)} if isinstance(suite, LocalSuite) else {}),
        "maxLiveWorkers": options.maxLiveWorkers,
        "prompt": prompt,
        "installedHost": installed,
        "timeoutMs": timeouts["trial_seconds"] * 1000,
        "graceMs": timeouts["grace_seconds"] * 1000,
    }


def runtime(
    environment: Path, host: str, archive: Path, archive_sha256: str, kind: str
) -> str:
    (environment / "Dockerfile").write_text(
        (DSH / "Dockerfile").read_text() + (DSH / f"{kind}.Dockerfile").read_text()
    )
    (environment / "driver").mkdir()
    for path in DSH.iterdir():
        if path.suffix in (".sh", ".ts", ".mjs"):
            shutil.copyfile(path, environment / "driver" / path.name)
    package = {"private": True, "dependencies": {"@deepseek-ai/dsh": host}}
    (environment / "package.json").write_text(
        json.dumps(package, separators=(",", ":")) + "\n"
    )
    lock = gzip.decompress((DSH / "locks" / f"{host}.yaml.gz").read_bytes())
    (environment / "pnpm-lock.yaml").write_bytes(lock)
    shutil.copyfile(archive, environment / "plugin.tgz")
    staged = environment / "plugin.tgz"
    if sha256(staged.read_bytes()).hexdigest() != archive_sha256:
        raise ValueError("Staged archive digest mismatch")
    return host_digest(staged)


def local_workspace(fixture: Path, destination: Path, task_config: dict):
    environment = destination / "environment"
    shutil.copytree(fixture / "environment/workspace", environment / "workspace")
    tests = destination / "tests"
    (tests / "test.sh").rename(tests / "check.sh")
    shutil.copyfile(ROOT / "runner/verify.sh", tests / "test.sh")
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
    (environment / "driver/reports").write_text(
        "".join(name + "\n" for name in reports)
    )
