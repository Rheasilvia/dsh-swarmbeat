import json
from pathlib import Path

import pytest

from runner.plan import freeze_plan
from study.qualification import calibration_summary, require_controls, verify_replay

EXPERIMENTS = Path(__file__).resolve().parents[1] / "experiments"


def test_live_comparisons_refuse_an_unqualified_build(tmp_path):
    archive = tmp_path / "work.tgz"
    archive.write_bytes(b"wrong")
    with pytest.raises(ValueError, match="archive"):
        require_controls(freeze_plan(EXPERIMENTS / "pilot.yaml"), archive, tmp_path)


def test_comparability_requires_every_declared_block_and_role():
    plan = freeze_plan(EXPERIMENTS / "pilot.yaml")
    sample = {"coordinator": ["r1", "r2"], "reviewer": ["w1"]}
    signatures = {row["key"]: sample for row in plan["trials"]}
    verify_replay(plan, signatures)
    key = plan["trials"][1]["key"]
    signatures[key] = {**sample, "reviewer": ["different"]}
    with pytest.raises(ValueError, match="alignment"):
        verify_replay(plan, signatures)
    del signatures[key]
    with pytest.raises(ValueError, match="incomplete"):
        verify_replay(plan, signatures)


def test_calibration_uses_only_valid_paid_same_plan_trials(tmp_path):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    for i, row in enumerate(plan["trials"]):
        trial = tmp_path / str(i)
        trial.mkdir()
        attempt = dict(
            valid=True, driver_exit="finished", verifier="separate", key=row["key"],
            reward=int(i < 6 or row["task"] == "ledger"), receipt={"members": ["coordinator"]},
            spend_usd=0.01, usage=[{"nano_usd": 10000000}], trial_id=str(i),
        )
        if i == 1:
            attempt["key"] = "unrelated"
        if i == 3:
            attempt.pop("usage")
        if i == 4:
            attempt["valid"] = False
        (trial / "attempt.json").write_text(json.dumps(attempt))
    verdicts = calibration_summary(plan, tmp_path)
    assert verdicts["ledger"]["status"] == "ceiling"
    assert verdicts["aliases"]["status"] == "ready"
    for task in ("migration", "drift", "retry"):
        assert verdicts[task]["status"] == "incomplete"
