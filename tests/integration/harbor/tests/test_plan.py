import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from runner.plan import fixture_digest, freeze_plan

ROOT = Path(__file__).resolve().parents[1]
SMOKE = ROOT / "experiments/smoke.yaml"


def preview(source: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "runner", "plan", str(source), *arguments],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )


def test_single_cell_preview_is_the_saved_plan(tmp_path: Path):
    output = tmp_path / "plan.json"
    result = preview(SMOKE, "--output", str(output))
    assert result.returncode == 0, result.stderr
    plan = json.loads(result.stdout)
    assert json.loads(output.read_bytes()) == plan == json.loads(preview(SMOKE).stdout)
    assert plan["permission_mode"] == "danger-full-access"
    [trial] = plan["trials"]
    assert trial["permission_mode"] == "danger-full-access"
    assert trial["task"] == "smoke"
    assert trial["prompt"] == "shipped"
    assert trial["build"] == "candidate"
    assert plan["variants"]["config"][trial["config"]] == {"maxLiveWorkers": 2}


def test_permission_mode_is_fixed_across_all_arms(tmp_path: Path):
    source = SMOKE.read_text()
    for invalid in (
        source.replace("danger-full-access", "workspace-write"),
        source.replace("  prompt:", "  permission_mode: danger-full-access\n  prompt:"),
        source + "permission_mode: danger-full-access\n",
    ):
        manifest = tmp_path / "experiment.yaml"
        output = tmp_path / "plan.json"
        manifest.write_text(invalid)
        failed = preview(manifest, "--output", str(output))
        assert failed.returncode == 2
        assert "permission_mode" in failed.stderr
        assert not output.exists()
        assert not failed.stdout


@pytest.fixture
def experiment(tmp_path: Path) -> Path:
    for folder in ("experiments", "suites", "variants"):
        shutil.copytree(ROOT / folder, tmp_path / folder)
    return tmp_path / "experiments/smoke.yaml"


def test_freeze_pins_source_bytes_and_upper_bounds(experiment: Path):
    plan = freeze_plan(experiment)
    assert plan["model"] == "deepseek-flash" and plan["thinking"] is False
    assert plan["host"] == "0.3.0-rc.2"
    rc1 = experiment.with_name("rc1.yaml")
    rc1.write_text(experiment.read_text().replace("0.3.0-rc.2", "0.3.0-rc.1"))
    assert freeze_plan(rc1)["host"] == "0.3.0-rc.1"
    assert plan["sampling"] == {"max_tokens": 4096, "temperature": 0, "top_p": 1}
    assert plan["pricing"]["id"] == "flash-2026-12-14"
    assert plan["pricing"]["off_peak_usd_per_million"]["cache_miss"] == 0.15
    assert plan["timeouts"] == {"trial_seconds": 300, "grace_seconds": 15}
    assert plan["budget"] == {"trial_usd": 1, "total_usd": 1}
    assert plan["bounds"] == {
        "trials": 1,
        "wall_seconds": 300,
        "spend_usd": 1,
        "request_usd": 0.3049152,
    }
    assert len(plan["plan_id"]) == 64
    assert len(plan["digests"]["variants/configs/standard.yaml"]) == 64
    assert plan["trials"][0]["task_sha256"] == plan["suite"]["tasks"][0]["sha256"]
    config = experiment.parent.parent / "variants/configs/standard.yaml"
    config.write_text("maxLiveWorkers: 32\n")
    updated = freeze_plan(experiment)
    assert updated["plan_id"] != plan["plan_id"]
    assert updated["trials"][0]["key"] != plan["trials"][0]["key"]
    assert plan["variants"]["config"]["standard"]["maxLiveWorkers"] == 2


@pytest.mark.parametrize(
    ("filename", "changes", "problem"),
    [
        ("experiments/smoke.yaml", {"host": "latest"}, "host"),
        ("experiments/smoke.yaml", {"pricing": "unknown"}, "pricing"),
        ("experiments/smoke.yaml", {"suite": "../missing"}, "suite"),
        ("experiments/smoke.yaml", {"sampling": {}}, "max_tokens"),
        ("experiments/smoke.yaml", {"model": "deepseek-v4-pro"}, "model"),
        ("experiments/smoke.yaml", {"design": "paired"}, "baseline"),
        ("experiments/smoke.yaml", {"design": "factorial"}, "baseline"),
        ("variants/configs/standard.yaml", {"maxLiveWorkers": 0}, "maxLiveWorkers"),
        ("variants/configs/standard.yaml", {"maxLiveWorkers": 33}, "maxLiveWorkers"),
        ("variants/configs/standard.yaml", {"maxLiveWorkers": True}, "maxLiveWorkers"),
        (
            "variants/configs/standard.yaml",
            {"defaultWorkspaceMode": "shared"},
            "defaultWorkspaceMode",
        ),
        (
            "variants/configs/standard.yaml",
            {"coordinatorCoalesceMs": 0},
            "coordinatorCoalesceMs",
        ),
        (
            "variants/configs/standard.yaml",
            {"permission_mode": "danger-full-access"},
            "permission_mode",
        ),
        (
            "variants/builds/candidate.yaml",
            {"archive_sha256": "latest"},
            "archive_sha256",
        ),
        ("variants/builds/candidate.yaml", {"revision": "main"}, "revision"),
        ("variants/prompts/shipped.yaml", {"system_prompt": "unsafe"}, "system_prompt"),
        ("variants/pricing/flash-2026-12-14.yaml", {"as_of": "latest"}, "as_of"),
        ("suites/smoke.yaml", {"track": ["A", "B"]}, "track"),
        ("suites/smoke.yaml", {"verifier": "shared"}, "verifier"),
    ],
)
def test_unpinned_or_unsupported_inputs_fail_preflight(
    experiment, filename, changes, problem
):
    path = experiment.parent.parent / filename
    path.write_text(yaml.safe_dump({**yaml.safe_load(path.read_text()), **changes}))
    with pytest.raises(ValueError, match=problem):
        freeze_plan(experiment)


def compare(experiment: Path, design: str) -> dict:
    manifest = yaml.safe_load(experiment.read_text())
    manifest.update(
        design=design,
        baseline={"prompt": "shipped", "config": "standard", "build": "candidate"},
        repetitions=3,
        seed=17,
    )
    for name in ["handoff", "continuity"]:
        path = experiment.parent.parent / "variants/prompts" / f"{name}.yaml"
        path.write_text(
            yaml.safe_dump(
                {"edits": [{"role": "worker", "before": "old", "after": name}]}
            )
        )
        manifest["matrix"]["prompt"].append(name)
    return manifest


def test_each_candidate_gets_an_independent_alternating_pair(experiment: Path):
    manifest = compare(experiment, "paired")
    experiment.write_text(yaml.safe_dump(manifest))
    plan = freeze_plan(experiment)
    assert plan["bounds"]["trials"] == 12
    assert len({row["key"] for row in plan["trials"]}) == 12
    for candidate in ["handoff", "continuity"]:
        pairs = [
            row for row in plan["trials"] if row["candidate"]["prompt"] == candidate
        ]
        assert [row["prompt"] for row in pairs] == [
            "shipped",
            candidate,
            candidate,
            "shipped",
            "shipped",
            candidate,
        ]
        assert len({row["block"] for row in pairs}) == 3


def test_factorial_randomizes_each_full_block_reproducibly(experiment: Path):
    manifest = compare(experiment, "factorial")
    manifest["host"] = "0.3.0-rc.1"
    manifest["matrix"]["config"].append("solo")
    (experiment.parent.parent / "variants/configs/solo.yaml").write_text(
        "maxLiveWorkers: 1\n"
    )
    experiment.write_text(yaml.safe_dump(manifest))
    plan = freeze_plan(experiment)
    assert plan == freeze_plan(experiment)
    assert plan["bounds"]["trials"] == 18
    assert plan["bounds"]["spend_usd"] == 15
    blocks = {row["block"] for row in plan["trials"]}
    assert len(blocks) == 3
    for block in blocks:
        cells = {
            (row["prompt"], row["config"])
            for row in plan["trials"]
            if row["block"] == block
        }
        assert cells == {
            ("shipped", "standard"),
            ("handoff", "standard"),
            ("continuity", "standard"),
            ("shipped", "solo"),
            ("handoff", "solo"),
            ("continuity", "solo"),
        }

    def order(frozen):
        return [(row["prompt"], row["config"]) for row in frozen["trials"]]

    manifest["seed"] = 18
    experiment.write_text(yaml.safe_dump(manifest))
    assert order(plan) != order(freeze_plan(experiment))


@pytest.mark.parametrize(
    ("field", "value", "problem"),
    [
        ("matrix", {"prompt": ["shipped", "shipped"]}, "Duplicate"),
        ("matrix", {"config": []}, "config"),
        ("matrix", {"prompt": ["shipped", "unknown"]}, "unknown"),
        ("baseline", {"prompt": "unknown"}, "baseline"),
        ("baseline", {"permission_mode": "danger-full-access"}, "permission_mode"),
        ("design", "single", "single"),
        ("order", "alternating", "order"),
    ],
)
def test_impossible_factorials_fail(experiment: Path, field: str, value, problem: str):
    manifest = compare(experiment, "factorial")
    if isinstance(value, dict):
        manifest[field].update(value)
    else:
        manifest[field] = value
    experiment.write_text(yaml.safe_dump(manifest))
    with pytest.raises(ValueError, match=problem):
        freeze_plan(experiment)


def test_track_b_requires_pinned_tasks_without_local_entries(experiment: Path):
    source = experiment.parent.parent / "suites/smoke.yaml"
    local = yaml.safe_load(source.read_text())["tasks"][0]
    external = {
        "id": "pinned-task",
        "sha256": "b" * 64,
        "base_image_digest": "sha256:" + "a" * 64,
    }
    suite = {
        "track": "B",
        "verifier": "shared",
        "dataset": "terminal-bench@2.0",
        "tasks": [external],
    }
    source.write_text(yaml.safe_dump(suite))
    assert freeze_plan(experiment)["suite"] == {"id": "smoke", **suite}
    for invalid in [
        {"dataset": "terminal-bench@latest"},
        {"tasks": [external, local]},
        {"tasks": [external, external]},
        {"tasks": [{**external, "base_image_digest": "node:latest"}]},
        {"tasks": [{**external, "sha256": "stale"}]},
    ]:
        source.write_text(yaml.safe_dump({**suite, **invalid}))
        with pytest.raises(ValueError):
            freeze_plan(experiment)


def test_track_a_smoke_content_matches_its_lock():

    [task] = freeze_plan(SMOKE)["suite"]["tasks"]
    directory = (
        ROOT.parents[1]
        / "fixtures/harbor/tasks"
        / task["split"]
        / task["category"]
        / task["id"]
    )
    assert fixture_digest(directory) == task["sha256"]


def test_development_suite_locks_six_categories(experiment: Path):
    manifest = yaml.safe_load(experiment.read_text())
    manifest["suite"] = "development"
    experiment.write_text(yaml.safe_dump(manifest))
    plan = freeze_plan(experiment)
    tasks = plan["suite"]["tasks"]
    assert len(tasks) == len({task["category"] for task in tasks}) == 6
    for task in tasks:
        directory = (
            ROOT.parents[1]
            / "fixtures/harbor/tasks/dev"
            / task["category"]
            / task["id"]
        )
        assert fixture_digest(directory) == task["sha256"]


def test_diagonal_pairs_do_not_schedule_extra_cells(experiment: Path):
    manifest = compare(experiment, "paired")
    del manifest["matrix"]
    manifest["cells"] = [
        manifest["baseline"],
        {"prompt": "handoff", "config": "solo", "build": "candidate"},
    ]
    (experiment.parent.parent / "variants/configs/solo.yaml").write_text(
        "maxLiveWorkers: 1\n"
    )
    experiment.write_text(yaml.safe_dump(manifest))
    plan = freeze_plan(experiment)
    assert len(plan["trials"]) == 6
    assert {(trial["prompt"], trial["config"]) for trial in plan["trials"]} == {
        ("shipped", "standard"),
        ("handoff", "solo"),
    }
    manifest["cells"].append(manifest["baseline"])
    experiment.write_text(yaml.safe_dump(manifest))
    with pytest.raises(ValueError, match="Duplicate"):
        freeze_plan(experiment)


def test_tool_descriptions_require_provider_transport(experiment: Path):
    prompt = experiment.parent.parent / "variants/prompts/shipped.yaml"
    prompt.write_text("tools: [{name: swarm, before: old, after: replacement}]\n")
    with pytest.raises(ValueError, match="transport"):
        freeze_plan(experiment)
    experiment.write_text(experiment.read_text() + "transport: assembly+provider\n")
    assert freeze_plan(experiment)["transport"] == "assembly+provider"


def test_before_any_draw_calibration_locks_the_pilot_including_handoff(experiment):
    calibration = experiment.with_name("calibration.yaml")
    pilot = experiment.with_name("pilot.yaml")
    first = freeze_plan(calibration)
    assert first["pilot_plan_id"] == freeze_plan(pilot)["plan_id"]
    handoff = experiment.parent.parent / "variants/prompts/handoff.yaml"
    handoff.write_text(
        handoff.read_text().replace("Choose the owner", "Choose a worker")
    )
    changed = freeze_plan(calibration)
    assert changed["pilot_plan_id"] == freeze_plan(pilot)["plan_id"]
    assert first["plan_id"] != changed["plan_id"]
