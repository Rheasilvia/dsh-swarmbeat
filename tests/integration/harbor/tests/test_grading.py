import io
import json
import os
import shutil
import subprocess
import tarfile
import tomllib
from hashlib import sha256
from pathlib import Path

import pytest

from runner.plan import freeze_plan
from runner.stage import FIXTURES, ROOT, stage


@pytest.fixture
def archive(tmp_path):
    path = tmp_path / "local.tgz"
    entry = tarfile.TarInfo("package/lib/index.js")
    entry.size = 3
    with tarfile.open(path, "w:gz") as package:
        package.addfile(entry, io.BytesIO(b"abc"))
    return path


@pytest.mark.parametrize(
    ("experiment", "wall_seconds"), [("calibration", 28_800), ("pilot", 21_600)]
)
def test_development_trials_stage_the_ten_minute_limit(
    tmp_path, archive, experiment, wall_seconds
):
    plan = freeze_plan(ROOT / f"experiments/{experiment}.yaml")
    row = plan["trials"][0]
    plan["variants"]["build"][row["build"]]["archive_sha256"] = sha256(
        archive.read_bytes()
    ).hexdigest()
    task = tmp_path / row["task"]
    driver = stage(plan, row, archive, task)
    config = tomllib.loads((task / "task.toml").read_text())

    assert config["agent"]["timeout_sec"] == 600
    assert driver["timeoutMs"] == 600_000
    assert driver["graceMs"] == 15_000
    assert plan["timeouts"] == {"trial_seconds": 600, "grace_seconds": 15}
    assert plan["bounds"]["wall_seconds"] == wall_seconds
    assert plan["budget"] == {"trial_usd": 1, "total_usd": 15}
    assert plan["bounds"]["spend_usd"] == 15


def prepare(tmp_path, archive, name):
    plan = freeze_plan(ROOT / "experiments/pilot.yaml")
    row = next(
        row
        for row in plan["trials"]
        if row["task"] == name and row["prompt"] == "shipped"
    )
    plan["variants"]["build"][row["build"]]["archive_sha256"] = sha256(
        archive.read_bytes()
    ).hexdigest()
    destination = tmp_path / name
    stage(plan, row, archive, destination)
    return destination


def grade(task: Path, change):
    sandbox = task.parent
    fixture = next((FIXTURES / "tasks/dev").glob(f"*/{task.name}"))
    workspace = task / "environment/workspace"
    script = task / "environment/driver/workspace.sh"
    artifacts = sandbox / "artifacts"
    output = sandbox / "verifier"
    output.mkdir()
    artifacts.mkdir()
    env = {
        "PATH": os.environ["PATH"],
        "HOME": str(sandbox),
        "GRADE_DIR": str(output),
        "TRANSFER_DIR": str(artifacts),
    }

    def run(cwd, *args):
        subprocess.run(["sh", *args], cwd=cwd, env=env, check=True, timeout=10)

    agent = sandbox / "agent"
    shutil.copytree(workspace, agent)
    run(agent, script, "init")
    change(fixture, agent)
    run(agent, script, "export")
    shutil.rmtree(agent)
    shutil.rmtree(sandbox / "baseline.git")
    verifier = sandbox / "clean"
    shutil.copytree(workspace, verifier)
    run(verifier, script, "init")
    run(verifier, task / "tests/test.sh")
    return int((output / "reward.txt").read_text()), json.loads(
        (output / "checks.json").read_text()
    )


def test_grades_committed_and_unstaged_files_on_clean_baseline(tmp_path, archive):
    task = prepare(tmp_path, archive, "ledger")

    def change(fixture, agent):
        shutil.copyfile(fixture / "solution/sales.ts", agent / "sales.ts")
        subprocess.run(
            [
                "git",
                "-c",
                "user.name=user",
                "-c",
                "user.email=a@b",
                "commit",
                "-am",
                "sales",
            ],
            cwd=agent,
            check=True,
        )
        shutil.copyfile(fixture / "solution/refunds.ts", agent / "refunds.ts")

    reward, checks = grade(task, change)
    assert reward == 1 and checks["sales"] and checks["refunds"]


@pytest.mark.parametrize(
    ("name", "report"), [("review", "report.json"), ("drift", "findings.json")]
)
def test_new_reports_are_in_patch_and_declared_artifacts(
    tmp_path, archive, name, report
):
    task = prepare(tmp_path, archive, name)

    def change(fixture, agent):
        shutil.copyfile(fixture / "solution" / report, agent / report)

    assert grade(task, change)[0] == 1
    configuration = tomllib.loads((task / "task.toml").read_text())
    assert configuration["verifier"]["environment_mode"] == "separate"
    assert configuration["verifier"]["network_mode"] == "no-network"
    assert f"/tmp/reports/{report}" in configuration["artifacts"]
    assert (tmp_path / "artifacts/reports" / report).read_bytes() == (
        tmp_path / "clean" / report
    ).read_bytes()


@pytest.mark.parametrize(
    ("name", "product"), [("review", "window.mjs"), ("migration", "v1.ts")]
)
def test_clean_product_constraint_includes_mode_changes(
    tmp_path, archive, name, product
):
    task = prepare(tmp_path, archive, name)

    def change(fixture, agent):
        shutil.copytree(fixture / "solution", agent, dirs_exist_ok=True)
        (agent / product).chmod(0o755)

    reward, checks = grade(task, change)
    assert reward == 0 and checks["forbidden_paths"] is False


def test_rejects_symlinked_deliverable_in_verifier(tmp_path, archive):
    task = prepare(tmp_path, archive, "review")

    def change(fixture, agent):
        (agent / "report.json").symlink_to(fixture / "solution/report.json")

    reward, checks = grade(task, change)
    assert reward == 0 and checks["regular_files"] is False
    assert not (tmp_path / "artifacts/reports/report.json").exists()


@pytest.mark.parametrize(
    "name", ["ledger", "drift", "migration", "review", "aliases", "retry"]
)
def test_only_the_oracle_satisfies_all_checks(tmp_path, archive, name):
    for variant in ("oracle", "nop", "missing"):
        root = tmp_path / variant
        task = prepare(root, archive, name)

        def change(fixture, agent):
            if variant != "nop":
                shutil.copytree(fixture / "solution", agent, dirs_exist_ok=True)
            if variant == "missing":
                shutil.copytree(fixture / "missing", agent, dirs_exist_ok=True)

        reward, checks = grade(task, change)
        assert reward == int(variant == "oracle"), checks
        assert all(checks.values()) == (variant == "oracle")
