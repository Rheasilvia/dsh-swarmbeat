from pathlib import Path
import pytest

from runner.plan import freeze_plan
from study.qualification import calibration_summary, replay_key
from study.schedule import blocks, validate_output
from test_qualification import calibration_attempt


def test_paired_screening_never_parallelizes_the_two_halves_of_a_pair():
    plan = freeze_plan(Path("experiments/pilot.yaml"))
    groups = blocks(plan)
    assert len(groups) == 18
    assert [i for group in groups for i in group] == list(range(36))
    for first, second in groups:
        assert plan["trials"][first]["block"] == plan["trials"][second]["block"]


def test_each_calibration_wave_has_at_most_one_slot_per_unresolved_task(tmp_path):
    plan = freeze_plan(Path("experiments/calibration.yaml"))
    assert blocks(plan) == [[0], [1], [2], [3], [4], [5]]
    for i in range(6):
        calibration_attempt(plan, tmp_path, i)
    assert blocks(plan, calibration_summary(plan, tmp_path)) == [
        [6],
        [7],
        [8],
        [9],
        [10],
        [11],
    ]
    for i in range(6, 12):
        calibration_attempt(plan, tmp_path, i, int(i == 8))
    assert blocks(plan, calibration_summary(plan, tmp_path)) == [[14]]
    for i in (14, 20, 26, 32, 38, 44):
        calibration_attempt(plan, tmp_path, i)
    assert blocks(plan, calibration_summary(plan, tmp_path)) == []


def test_live_schedule_refuses_to_reuse_output_or_launch_without_credentials(
    tmp_path, monkeypatch
):
    plan = freeze_plan(Path("experiments/calibration.yaml"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    with pytest.raises(ValueError, match="credential"):
        validate_output(plan, tmp_path)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    folder = tmp_path / "calibration"
    folder.mkdir()
    with pytest.raises(ValueError, match="existing"):
        validate_output(plan, tmp_path)


def test_factorial_development_blocks_can_run_with_both_pinned_builds(
    tmp_path, monkeypatch
):
    from hashlib import sha256
    from study.qualification import archives_by_build

    plan = freeze_plan(Path("experiments/pilot.yaml"))
    plan["design"] = "factorial"
    plan["variants"]["build"] = {}
    archives = {}
    for name in ("corrected", "second"):
        path = tmp_path / name
        path.write_bytes(name.encode())
        plan["variants"]["build"][name] = {
            "archive_sha256": sha256(path.read_bytes()).hexdigest()
        }
        archives[name] = path
    plan["trials"] = [
        {**row, "build": build} for build in archives for row in plan["trials"][:2]
    ]
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    assert validate_output(plan, tmp_path) == tmp_path / "pilot"
    assert blocks(plan) == [[0, 1, 2, 3]]
    assert archives_by_build(plan, list(reversed(archives.values()))) == archives
    plan["suite"]["track"] = "B"
    with pytest.raises(ValueError, match="development"):
        validate_output(plan, tmp_path)


def test_calibration_resume_requires_the_exact_plan_billing_and_contiguous_slots(
    tmp_path, monkeypatch
):
    import json
    from runner.billing import Ledger

    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    plan = freeze_plan(Path("experiments/calibration.yaml"))
    root = tmp_path / "calibration"
    root.mkdir()
    manifest = root / "plan.json"
    manifest.write_text(json.dumps(plan))
    control = root / "replay_key.txt"
    control.write_text(replay_key(plan))
    ledger = tmp_path / "usage.sqlite"

    def billed(index, score):
        billing = Ledger(ledger, plan, plan["trials"][index], 15)
        folder = calibration_attempt(
            plan, root, index, score, attempt_id=billing.attempt_id
        )
        usage = json.loads((folder / "attempt.json").read_text())["usage"][0]
        billing.reconcile(billing.reserve(), usage)

    billed(0, 1)
    billed(6, 0)
    assert validate_output(plan, tmp_path, resume=True) == root
    assert blocks(plan, calibration_summary(plan, root)) == [[1], [2], [3], [4], [5]]
    with pytest.raises(ValueError, match="calibration"):
        validate_output(
            freeze_plan(Path("experiments/pilot.yaml")), tmp_path, resume=True
        )
    manifest.write_text("{}")
    with pytest.raises(ValueError, match="plan"):
        validate_output(plan, tmp_path, resume=True)
    manifest.write_text(json.dumps(plan))
    control.write_text("stale")
    with pytest.raises(ValueError, match="replay"):
        validate_output(plan, tmp_path, resume=True)
    control.write_text(replay_key(plan))
    billed(7, 0)
    with pytest.raises(ValueError, match="evidence"):
        validate_output(plan, tmp_path, resume=True)
    billed(1, 1)
    assert validate_output(plan, tmp_path, resume=True) == root
    ledger.rename(tmp_path / "original.sqlite")
    Ledger(ledger, plan, plan["trials"][0], 15)
    with pytest.raises(ValueError, match="ledger"):
        validate_output(plan, tmp_path, resume=True)
