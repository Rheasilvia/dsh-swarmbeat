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


def test_real_beat_docker_trial_delivers_once_and_grades_separately(tmp_path: Path, archive: Path):
    plan = freeze_plan(SMOKE)
    attempt = tmp_path / "attempt"
    result = run_trial(plan, 0, archive, attempt)
    assert result == json.loads((attempt / "attempt.json").read_text())
    assert result["key"] == plan["trials"][0]["key"]
    assert result["valid"] and result["driver_exit"] == "finished"
    assert result["verifier"] == "separate" and result["reward"] == 1
    assert result["calls"] > 0
    assert result["receipt"]["permissions"] == {
        "preset": "danger-full-access",
        "approval": "never",
        "sandbox": "danger-full-access",
        "members": ["coordinator", "reviewer"],
    }
    assert result["receipt"]["commandRuns"] == result["receipt"]["deliveries"] == 1
    assert result["receipt"]["installedHost"] == result["host_sha256"]


def test_idle_without_done_grades_workspace_before_deadline(tmp_path: Path, archive: Path):
    plan = freeze_plan(SMOKE)
    plan["timeouts"] = {"trial_seconds": 12, "grace_seconds": 1}
    replies = json.loads((ROOT.parents[1] / "fixtures/harbor/providers/smoke.json").read_text())
    replies["root"] = replies["root"][:2]
    replies["reviewer"] = replies["reviewer"][:2] + [{"text": "File ready."}]
    script = tmp_path / "stall.json"
    script.write_text(json.dumps(replies))
    result = run_trial(plan, 0, archive, tmp_path / "attempt", script)
    assert result["valid"] and result["driver_exit"] == "stalled_without_done"
    assert result["finished"] is False and result["reward"] == 1
    assert 1000 <= result["receipt"]["elapsedMs"] < 12000
