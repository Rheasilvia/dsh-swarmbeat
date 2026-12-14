import json
from pathlib import Path

import pytest

from runner.plan import freeze_plan
from test_report import attempt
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


def calibration_attempt(plan, root, index, reward=1, exit="finished", **fields):
    folder = attempt(plan, root / str(index), index, exit, reward)
    path = folder / "attempt.json"
    data = json.loads(path.read_text())
    data.update(mode="live", errors=[])
    data.update(fields)
    path.write_text(json.dumps(data))
    return folder


def test_calibration_stops_at_the_first_mixed_prefix_and_exhausts_uniform_tasks(
    tmp_path,
):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    for i, row in enumerate(plan["trials"]):
        if row["task"] == "aliases" and row["repetition"] <= 2:
            calibration_attempt(plan, tmp_path, i, int(i == 0), "stalled_without_done")
        if row["task"] == "migration" and row["repetition"] <= 3:
            calibration_attempt(plan, tmp_path, i, int(row["repetition"] != 3))
        if row["task"] in {"ledger", "drift"}:
            calibration_attempt(plan, tmp_path, i, int(row["task"] == "ledger"))
        if row["task"] == "review" and row["repetition"] <= 2:
            calibration_attempt(plan, tmp_path, i)
    verdicts = calibration_summary(plan, tmp_path)
    assert verdicts["aliases"]["status"] == "ready"
    assert verdicts["aliases"]["valid"] == 2
    assert verdicts["aliases"]["accepted"] == 1
    assert verdicts["aliases"]["unstarted"] == 6
    assert verdicts["migration"]["status"] == "ready"
    assert verdicts["migration"]["valid"] == 3
    assert verdicts["ledger"]["status"] == "ceiling"
    assert verdicts["drift"]["status"] == "floor"
    assert verdicts["review"]["status"] == verdicts["retry"]["status"] == "incomplete"


@pytest.mark.parametrize(
    "fault",
    [
        {"key": "unrelated"},
        {"mode": "scripted", "usage": []},
        {"usage": []},
        {"calls": 2},
        {"spend_usd": 0},
        {"verifier": "shared"},
        {"checks": {}},
        {"valid": False},
        {"attempt_id": "0"},
        {"trial_id": "0"},
        {"harbor_id": "raw-0"},
    ],
)
def test_invalid_or_reused_evidence_blocks_even_a_later_mix(tmp_path, fault):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    calibration_attempt(plan, tmp_path, 0)
    calibration_attempt(plan, tmp_path, 6, **fault)
    calibration_attempt(plan, tmp_path, 12, 0)
    result = calibration_summary(plan, tmp_path)["aliases"]
    assert result["status"] == "incomplete"
    assert result["invalid"] == 1
    assert result["valid"] == 2


def test_only_the_contiguous_prefix_ending_at_first_mix_can_qualify(tmp_path):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    calibration_attempt(plan, tmp_path, 0)
    calibration_attempt(plan, tmp_path, 12, 0)
    calibration_attempt(plan, tmp_path, 1)
    calibration_attempt(plan, tmp_path, 7, 0)
    calibration_attempt(plan, tmp_path, 13)
    calibration_attempt(plan, tmp_path, 2)
    changed = calibration_attempt(plan, tmp_path, 8, 0)
    (changed / "plan.json").write_text("{}")
    calibration_attempt(plan, tmp_path, 3)
    absent = calibration_attempt(plan, tmp_path, 9, 0)
    (absent / "raw/9/result.json").unlink()
    result = calibration_summary(plan, tmp_path)
    assert all(row["status"] == "incomplete" for row in result.values())


def test_paid_deadline_consumes_a_slot_without_substituting_for_a_valid_failure(
    tmp_path,
):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    calibration_attempt(plan, tmp_path, 0)
    calibration_attempt(
        plan,
        tmp_path,
        6,
        exit="timeout",
        elapsed_seconds=304,
        errors=["Trial deadline expired"],
        verifier=None,
    )
    before = calibration_summary(plan, tmp_path)["aliases"]
    assert before["status"] == "incomplete"
    assert before["valid"] == before["accepted"] == 1
    calibration_attempt(plan, tmp_path, 12, 0)
    after = calibration_summary(plan, tmp_path)["aliases"]
    assert after["status"] == "ready"
    assert after["invalid"] == after["timeouts"] == 1
    assert after["valid"] == 2
    assert after["accepted"] == 1
    assert after["unstarted"] == 5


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
    controls = history_controls()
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


def history_controls():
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
    return {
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


def test_pilot_requires_current_controls_for_calibration_and_comparison(
    tmp_path, monkeypatch
):
    from hashlib import sha256
    from shutil import copytree
    from study import qualification

    monkeypatch.setattr(qualification, "ROOT", tmp_path)
    for area in ("experiments", "suites", "variants"):
        copytree(EXPERIMENTS.parent / area, tmp_path / area)
    archive = tmp_path / "test.tgz"
    archive.write_bytes(b"test")
    build = tmp_path / "variants/builds/corrected.yaml"
    build.write_text(
        f"revision: {'a' * 40}\narchive_sha256: {sha256(b'test').hexdigest()}\n"
    )
    pilot = freeze_plan(tmp_path / "experiments/pilot.yaml")
    calibration = freeze_plan(tmp_path / "experiments/calibration.yaml")

    def record(plan):
        key = qualification.control_key(plan, archive)
        root = tmp_path / "controls" / key
        root.mkdir(parents=True)
        data = {
            "control_key": key,
            "plan_id": plan["plan_id"],
            "trials": len(plan["trials"]),
            "history": {
                "corrected": {
                    "host": plan["host"],
                    "archive_sha256": sha256(b"test").hexdigest(),
                    "controls": history_controls(),
                }
            },
            "signatures": {
                row["key"]: {"coordinator": ["same"]} for row in plan["trials"]
            },
            "checks": {task["id"]: "contract" for task in plan["suite"]["tasks"]},
        }
        path = root / "passed.json"
        path.write_text(json.dumps(data))
        return path

    record(pilot)
    with pytest.raises(ValueError, match="study.replay"):
        require_controls(pilot, archive, tmp_path)
    proof = record(calibration)
    require_controls(calibration, archive, tmp_path)
    from runner.billing import Ledger

    folder = tmp_path / "calibration"
    folder.mkdir()
    (folder / "plan.json").write_text(json.dumps(calibration))
    (folder / "replay_key.txt").write_text(qualification.replay_key(calibration))
    for index in range(12):
        row = calibration["trials"][index]
        billing = Ledger(tmp_path / "usage.sqlite", calibration, row, 15)
        trial = calibration_attempt(
            calibration, folder, index, int(index < 6), attempt_id=billing.attempt_id
        )
        usage = json.loads((trial / "attempt.json").read_text())["usage"][0]
        billing.reconcile(billing.reserve(), usage)
    require_controls(pilot, archive, tmp_path)
    (folder / "11").rename(folder / "excess")
    with pytest.raises(ValueError, match="unexpected"):
        require_controls(pilot, archive, tmp_path)
    data = json.loads(proof.read_text())
    del data["checks"]["aliases"]
    proof.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="study.replay"):
        require_controls(pilot, archive, tmp_path)
