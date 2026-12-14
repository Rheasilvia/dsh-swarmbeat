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
            valid=True,
            driver_exit="finished",
            verifier="separate",
            key=row["key"],
            reward=int(i < 6 or row["task"] == "ledger"),
            receipt={"members": ["coordinator"]},
            spend_usd=0.01,
            usage=[{"nano_usd": 10000000}],
            trial_id=str(i),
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


def test_track_b_needs_complete_qualified_replay_for_all_builds(tmp_path):
    from hashlib import sha256
    from study.qualification import control_key
    from study.replay import replay

    plan = freeze_plan(EXPERIMENTS / "qualified-smoke.yaml")
    plan["suite"].update(track="B", id="external", verifier="shared")
    archives = []
    for name in ("corrected", "second"):
        path = tmp_path / f"{name}.tgz"
        path.write_bytes(name.encode())
        archives.append(path)
        digest = sha256(path.read_bytes()).hexdigest()
        plan["variants"]["build"][name] = {"archive_sha256": digest}
    plan["trials"].append({**plan["trials"][0], "key": "another", "build": "second"})
    with pytest.raises(ValueError, match="study.replay"):
        require_controls(plan, archives[0], tmp_path)
    with pytest.raises(ValueError, match="every build"):
        replay(plan, archives[:1], tmp_path, 1)
    key = control_key(plan, archives[0])
    assert control_key(plan, archives[1]) == key
    directory = tmp_path / "controls" / key
    directory.mkdir(parents=True, exist_ok=True)
    passed = directory / "passed.json"
    passed.write_text(json.dumps({"control_key": key}))
    with pytest.raises(ValueError, match="study.replay"):
        require_controls(plan, archives[0], tmp_path)
    fork = dict(
        requested="coordinator",
        reported="coordinator",
        rejected=False,
        sourcePrefixSize=12,
        inheritedEventCount=12,
        samePrefix=True,
        seeded=True,
        marker=True,
        notice=True,
    )
    cold = dict(
        requested=None,
        reported=None,
        rejected=False,
        sourcePrefixSize=12,
        inheritedEventCount=0,
        samePrefix=False,
        seeded=False,
        marker=False,
        notice=False,
    )
    controls = {
        "fork": fork,
        "cold": cold,
        "empty": dict(
            cold,
            requested="coordinator",
            rejected=True,
            sourcePrefixSize=0,
            samePrefix=True,
        ),
    }
    signatures = {row["key"]: {"coordinator": ["same"]} for row in plan["trials"]}
    record = {
        "control_key": key,
        "plan_id": plan["plan_id"],
        "trials": 2,
        "signatures": signatures,
        "history": {
            name: {**build, "host": plan["host"], "controls": controls}
            for name, build in plan["variants"]["build"].items()
        },
    }
    passed.write_text(json.dumps(record))
    assert replay(plan, archives[::-1], tmp_path, 1) == record
    for archive in archives:
        require_controls(plan, archive, tmp_path)
    signatures["another"] = {"coordinator": ["drift"]}
    passed.write_text(json.dumps(record))
    with pytest.raises(ValueError, match="study.replay"):
        require_controls(plan, archives[0], tmp_path)
