import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event

import pytest

from runner.billing import Ledger
from runner.plan import freeze_plan
from study import schedule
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


def test_each_calibration_prefix_has_at_most_one_slot_per_unresolved_task(tmp_path):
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
    plan["suite"] = {**plan["suite"], "track": "B", "id": "track-b-subset"}
    assert validate_output(plan, tmp_path) == tmp_path / "track-b-subset"
    plan["suite"] = {**plan["suite"], "track": "A", "id": "held-out"}
    assert validate_output(plan, tmp_path) == tmp_path / "held-out"
    plan["design"] = "single"
    with pytest.raises(ValueError, match="development"):
        validate_output(plan, tmp_path)


@pytest.fixture
def calibration(tmp_path):
    plan = freeze_plan(Path("experiments/calibration.yaml"))
    root = tmp_path / "calibration"
    root.mkdir()
    (root / "plan.json").write_text(json.dumps(plan))
    (root / "replay_key.txt").write_text(replay_key(plan))
    return plan, root


def billed_attempt(plan, root, index, score):
    billing = Ledger(root.parent / "usage.sqlite", plan, plan["trials"][index], 15)
    folder = calibration_attempt(
        plan, root, index, score, attempt_id=billing.attempt_id
    )
    record = json.loads((folder / "attempt.json").read_text())
    billing.reconcile(billing.reserve(), record["usage"][0])
    return record


def test_calibration_resume_requires_the_exact_plan_billing_and_contiguous_slots(
    tmp_path, monkeypatch, calibration
):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    plan, root = calibration
    manifest = root / "plan.json"
    control = root / "replay_key.txt"
    ledger = tmp_path / "usage.sqlite"

    billed_attempt(plan, root, 0, 1)
    billed_attempt(plan, root, 6, 0)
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
    billed_attempt(plan, root, 7, 0)
    with pytest.raises(ValueError, match="evidence"):
        validate_output(plan, tmp_path, resume=True)
    billed_attempt(plan, root, 1, 1)
    assert validate_output(plan, tmp_path, resume=True) == root
    ledger.rename(tmp_path / "original.sqlite")
    Ledger(ledger, plan, plan["trials"][0], 15)
    with pytest.raises(ValueError, match="ledger"):
        validate_output(plan, tmp_path, resume=True)


def run_offline(monkeypatch, calibration, trial, jobs=1):
    plan, root = calibration
    monkeypatch.setattr(schedule, "ProcessPoolExecutor", ThreadPoolExecutor)
    monkeypatch.setattr(schedule, "run_trial", trial)
    schedule.run_schedule(
        plan, {name: root for name in plan["variants"]["build"]}, root, jobs=jobs, limit=15
    )


@pytest.mark.parametrize("stale", [False, True])
def test_completed_calibration_resume_restores_difficulty_without_new_trials(
    calibration, monkeypatch, stale
):
    plan, root = calibration
    report = root / "difficulty.json"
    for index in range(12):
        billed_attempt(plan, root, index, int(index < 6))
    if stale:
        report.write_text("{}")

    def unexpected_trial(*args, **kwargs):
        pytest.fail("Completed calibration must not dispatch another trial")

    run_offline(monkeypatch, calibration, unexpected_trial)
    progress = json.loads(report.read_text())
    assert len(progress) == 6
    assert all(
        t["attempted"] == 2 and t["status"] == "ready" for t in progress.values()
    )


def test_a_slow_partial_attempt_does_not_block_other_tasks(calibration, monkeypatch):
    plan, root = calibration
    writing = Event()
    advanced = Event()

    def trial(plan, index, archive, output, *, live, ledger, max_usd):
        row = plan["trials"][index]
        assert live and ledger == root.parent / "usage.sqlite" and max_usd == 15
        if index == 0:
            output.mkdir()
            writing.set()
            assert advanced.wait(timeout=10)
            output.rmdir()
        elif index == 1:
            assert writing.wait(timeout=10)
        elif index == 7:
            progress = json.loads((root / "difficulty.json").read_text())
            assert progress["aliases"]["attempted"] == 0
            advanced.set()
        score = int(row["repetition"] == 1 or row["task"] == "retry")
        return billed_attempt(plan, root, index, score)

    run_offline(monkeypatch, calibration, trial, jobs=2)
    progress = json.loads((root / "difficulty.json").read_text())
    assert progress.pop("retry")["attempted"] == 8
    assert len(progress) == 5
    assert all(
        t["attempted"] == 2 and t["status"] == "ready" for t in progress.values()
    )


@pytest.mark.parametrize(
    "exit, fault, message",
    [
        ("provider_error", None, "controller"),
        ("budget_aborted", None, "controller"),
        ("finished", "corrupt", "evidence"),
        ("finished", "missing", "evidence"),
    ],
)
def test_fatal_calibration_result_stops_paid_dispatch(
    calibration, monkeypatch, exit, fault, message
):
    started = []

    def trial(plan, index, archive, output, **options):
        started.append(index)
        assert started == [0]
        if fault == "corrupt":
            output.mkdir()
        return {"trial_id": str(index), "driver_exit": exit, "reward": None}

    with pytest.raises(ValueError, match=message):
        run_offline(monkeypatch, calibration, trial)


def test_calibration_rejects_an_unmatched_charge_at_completion(
    calibration, monkeypatch
):
    def trial(plan, index, archive, output, *, live, ledger, max_usd):
        row = plan["trials"][index]
        record = billed_attempt(plan, output.parent, index, int(row["repetition"] == 1))
        if index == 11:
            Ledger(ledger, plan, row, max_usd).reserve()
        return record

    with pytest.raises(ValueError, match="ledger"):
        run_offline(monkeypatch, calibration, trial)
