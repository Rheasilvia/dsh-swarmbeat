import json
import os
from pathlib import Path

import pytest

from runner.plan import freeze_plan
from runner.trial import run_trial

ROOT = Path(__file__).resolve().parents[1]
SMOKE = ROOT / "experiments/smoke.yaml"


def test_unpinned_archive_fails_before_harbor(tmp_path: Path):
    candidate = tmp_path / "candidate.tgz"
    candidate.write_bytes(b"not the selected build")
    with pytest.raises(ValueError, match="archive digest"):
        run_trial(freeze_plan(SMOKE), 0, candidate, tmp_path / "attempt")
    assert not (tmp_path / "attempt").exists()


@pytest.fixture
def archive() -> Path:
    if not os.environ.get("HARBOR_TEST_ARCHIVE"):
        pytest.skip("Set HARBOR_TEST_ARCHIVE to the pinned smoke archive to run Docker")
    return Path(os.environ["HARBOR_TEST_ARCHIVE"])


def test_real_beat_docker_trial_delivers_once_and_grades_separately(
    tmp_path: Path, archive: Path
):
    plan = freeze_plan(SMOKE)
    attempt = tmp_path / "attempt"
    result = run_trial(plan, 0, archive, attempt)
    assert result == json.loads((attempt / "attempt.json").read_text())
    assert result["key"] == plan["trials"][0]["key"]
    assert result["valid"] and result["driver_exit"] == "finished"
    assert result["verifier"] == "separate" and result["reward"] == 1
    assert result["calls"] > 0
    record = attempt / "raw" / result["trial_id"] / "agent" / "installation.json"
    image = json.loads(record.read_text())["image_sha256"]
    assert result["image_sha256"] == image
    assert result["receipt"]["activeWorkers"] == ["reviewer"]
    assert image.startswith("sha256:") and len(image) == 71
    assert result["receipt"]["permissions"] == {
        "preset": "danger-full-access",
        "approval": "never",
        "sandbox": "danger-full-access",
        "members": ["coordinator", "reviewer"],
    }
    assert result["receipt"]["commandRuns"] == result["receipt"]["deliveries"] == 1
    assert result["receipt"]["installedHost"] == result["host_sha256"]


def test_idle_without_done_grades_workspace_before_deadline(
    tmp_path: Path, archive: Path
):
    plan = freeze_plan(SMOKE)
    plan["timeouts"] = {"trial_seconds": 12, "grace_seconds": 1}
    replies = json.loads(
        (ROOT.parents[1] / "fixtures/harbor/providers/smoke.json").read_text()
    )
    replies["root"] = replies["root"][:2]
    replies["reviewer"] = replies["reviewer"][:2] + [{"text": "File ready."}]
    script = tmp_path / "stall.json"
    script.write_text(json.dumps(replies))
    result = run_trial(plan, 0, archive, tmp_path / "attempt", script)
    assert result["valid"] and result["driver_exit"] == "stalled_without_done"
    assert result["finished"] is False and result["reward"] == 1
    assert 1000 <= result["receipt"]["elapsedMs"] < 12000


def test_coordinator_only_idle_is_also_a_stall(tmp_path: Path, archive: Path):
    plan = freeze_plan(SMOKE)
    plan["timeouts"] = {"trial_seconds": 15, "grace_seconds": 1}
    script = tmp_path / "idle.json"
    script.write_text(json.dumps({"root": [{"text": "Waiting."}]}))
    result = run_trial(plan, 0, archive, tmp_path / "attempt", script)
    assert result["valid"] and result["driver_exit"] == "stalled_without_done"
    assert result["receipt"]["members"] == ["coordinator"]
    assert result["receipt"]["activeWorkers"] == []
    assert result["reward"] == 0


@pytest.mark.parametrize("cap", [1, 2])
def test_overlay_controls_second_admission_while_first_worker_is_live(
    tmp_path: Path, archive: Path, cap: int
):
    plan = freeze_plan(SMOKE)
    plan["variants"]["config"]["standard"]["maxLiveWorkers"] = cap
    plan["timeouts"] = {"trial_seconds": 30, "grace_seconds": 1}
    replies = json.loads(
        (ROOT.parents[1] / "fixtures/harbor/providers/smoke.json").read_text()
    )
    replies["root"].insert(
        1,
        {
            "tool": "swarm",
            "args": {
                "action": "add",
                "name": "auditor",
                "brief": "Read the board and wait quietly.",
            },
        },
    )
    replies["auditor"] = [
        {"tool": "read_board", "args": {"since": 0}},
        {"tool": "swarm_wait", "args": {"since": 2, "mentions_only": True}},
    ]
    script = tmp_path / "capacity.json"
    script.write_text(json.dumps(replies))
    result = run_trial(plan, 0, archive, tmp_path / "attempt", script)
    assert result["valid"] and result["reward"] == 1
    receipt = result["receipt"]
    assert receipt["maxLiveWorkers"] == cap
    assert "reviewer" in receipt["members"]
    assert ("auditor" in receipt["members"]) == (cap == 2)
    assert receipt["quotaRejected"] == (cap == 1)


def test_stale_same_version_image_stops_before_inference(tmp_path: Path, archive: Path):
    import asyncio
    from runner.provider import ScriptedProvider
    from runner.stage import FIXTURES, stage
    from runner.trial import rollout

    plan = freeze_plan(SMOKE)
    task = tmp_path / "smoke"
    config = stage(plan, plan["trials"][0], archive, task)
    with (task / "environment/Dockerfile").open("a") as image:
        image.write(
            '\nRUN echo " " >> "$DSH_HOME/profiles/custom/node_modules/dsh-swarmbeat/lib/index.js"\n'
        )
    with ScriptedProvider(FIXTURES / "providers/smoke.json", "smoke") as provider:
        outcome = asyncio.run(rollout(plan, config, task, tmp_path, provider))
    assert not outcome.ok
    assert provider.requests == []
    folder = tmp_path / "raw" / outcome.trial_name
    setup = json.loads((folder / "agent/installation.json").read_text())
    assert setup["installedHost"] != config["installedHost"]
    assert setup["host"] == plan["host"]
