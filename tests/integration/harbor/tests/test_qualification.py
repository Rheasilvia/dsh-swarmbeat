import json
from functools import cache
from pathlib import Path

import pytest

from runner.plan import freeze_plan
from test_report import attempt
from study.selfcheck import TASKS, grade, check_fixtures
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


@cache
def verified_checks(category, name, reward):
    return grade(TASKS / category / name, "oracle" if reward else "missing")[1]


def calibration_attempt(plan, root, index, reward=1, exit="finished", **fields):
    folder = attempt(plan, root / str(index), index, exit, reward)
    path = folder / "attempt.json"
    data = json.loads(path.read_text())
    raw = folder / "raw" / str(index)
    result = raw / "result.json"
    result.write_text(
        json.dumps(
            {
                **json.loads(result.read_text()),
                "agent_info": {"version": plan["host"]},
            }
        )
    )
    receipt = {
        "exit": exit,
        "finished": exit == "finished",
        "maxLiveWorkers": 2,
        "installedHost": "e" * 64,
        "commandRuns": 1,
        "commandResults": 1,
        "deliveries": 1,
        "members": ["coordinator"],
        "permissions": {
            "preset": "danger-full-access",
            "sandbox": "danger-full-access",
            "approval": "never",
            "members": ["coordinator"],
        },
    }
    (raw / "agent").mkdir()
    (raw / "agent/receipt.json").write_text(json.dumps(receipt))
    data.update(
        mode="live",
        errors=[],
        host_sha256="e" * 64,
        receipt={**receipt, "activeWorkers": []},
        wording=[{"role": "coordinator", "member": "coordinator"}],
    )
    if data["valid"]:
        task = next(
            t
            for t in plan["suite"]["tasks"]
            if t["id"] == plan["trials"][index]["task"]
        )
        data["checks"] = verified_checks(task["category"], task["id"], reward)
    data.update(fields)
    (raw / "verifier").mkdir()
    (raw / "verifier/checks.json").write_text(json.dumps(data["checks"]))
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
        elapsed_seconds=plan["timeouts"]["trial_seconds"],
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
    for name in (plan["trials"][0]["build"], "second"):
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


@pytest.fixture
def paid_calibration(tmp_path, monkeypatch):
    from hashlib import sha256
    from shutil import copytree
    import yaml
    from study import qualification

    monkeypatch.setattr(qualification, "ROOT", tmp_path)
    for area in ("experiments", "suites", "variants"):
        copytree(EXPERIMENTS.parent / area, tmp_path / area)
    archive = tmp_path / "test.tgz"
    archive.write_bytes(b"test")
    cal_yaml = yaml.safe_load((tmp_path / "experiments/calibration.yaml").read_text())
    build_name = cal_yaml["matrix"]["build"][0]
    build = tmp_path / f"variants/builds/{build_name}.yaml"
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
                name: {
                    "host": plan["host"],
                    "archive_sha256": build["archive_sha256"],
                    "controls": history_controls(),
                }
                for name, build in plan["variants"]["build"].items()
            },
            "signatures": {
                row["key"]: {"coordinator": ["same"]} for row in plan["trials"]
            },
            "checks": check_fixtures(plan),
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
    return pilot, calibration, archive, proof, record


def test_changed_pilot_invalidates_existing_draws_even_after_new_replay(
    tmp_path, monkeypatch, paid_calibration
):
    from study.schedule import validate_output

    pilot, calibration, archive, _, record = paid_calibration
    require_controls(pilot, archive, tmp_path)
    alternate_manifest = tmp_path / "experiments/alternate.yaml"
    alternate_manifest.write_text((tmp_path / "experiments/pilot.yaml").read_text())
    alternate = freeze_plan(alternate_manifest)
    record(alternate)
    with pytest.raises(ValueError, match="pilot"):
        require_controls(alternate, archive, tmp_path)
    handoff = tmp_path / "variants/prompts/handoff.yaml"
    original = handoff.read_text()
    handoff.write_text(original.replace("Choose the owner", "Assign an owner"))
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    with pytest.raises(ValueError, match="pilot"):
        validate_output(calibration, tmp_path, resume=True)
    with pytest.raises(ValueError, match="pilot"):
        require_controls(calibration, archive, tmp_path)
    revised = freeze_plan(tmp_path / "experiments/pilot.yaml")
    record(revised)
    record(freeze_plan(tmp_path / "experiments/calibration.yaml"))
    with pytest.raises(ValueError, match="plan"):
        require_controls(revised, archive, tmp_path)


@pytest.mark.parametrize("design", ["paired", "factorial"])
def test_multi_builds_still_require_and_accept_calibrated_baseline(
    tmp_path, paid_calibration, design
):
    import yaml

    _, _, archive, _, record = paid_calibration
    path = tmp_path / "experiments/other.yaml"
    manifest = yaml.safe_load(path.with_name("pilot.yaml").read_text())
    manifest["design"] = design
    manifest["order"] = "randomized-block"
    manifest["matrix"]["build"].append("candidate")
    path.write_text(yaml.safe_dump(manifest))
    plan = freeze_plan(path)
    record(plan)
    require_controls(plan, archive, tmp_path)
    (tmp_path / "calibration/plan.json").unlink()
    with pytest.raises(ValueError, match="calibration plan"):
        require_controls(plan, archive, tmp_path)


def test_pilot_requires_current_controls_for_calibration_and_comparison(
    tmp_path, paid_calibration
):
    pilot, _, archive, proof, _ = paid_calibration
    folder = tmp_path / "calibration"
    (folder / "11").rename(folder / "excess")
    with pytest.raises(ValueError, match="unexpected"):
        require_controls(pilot, archive, tmp_path)
    (folder / "excess").rename(folder / "11")
    data = json.loads(proof.read_text())
    data["checks"]["aliases"] = "invented"
    proof.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="study.replay"):
        require_controls(pilot, archive, tmp_path)


def test_timeout_with_an_open_reservation_is_visible_and_blocks_more_spend(tmp_path):
    from study.schedule import blocks

    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    calibration_attempt(plan, tmp_path, 0)
    calibration_attempt(
        plan,
        tmp_path,
        6,
        exit="timeout",
        elapsed_seconds=plan["timeouts"]["trial_seconds"] + 4,
        errors=["Trial deadline expired"],
        usage=[None],
        spend_usd=None,
        reserved_usd=0.3049152,
        verifier=None,
    )
    calibration_attempt(plan, tmp_path, 12, 0)
    summary = calibration_summary(plan, tmp_path)
    row = summary["aliases"]
    assert row["timeouts"] == 1
    assert row["unresolved_usage"] == 1
    assert row["failed"] == row["accepted"] == 1
    assert row["valid"] == 2 and row["attempted"] == 3
    assert row["status"] == "incomplete"
    with pytest.raises(ValueError, match="evidence"):
        blocks(plan, summary)


@pytest.mark.parametrize(
    "fault",
    ["permissions", "cap", "version", "installed", "raw", "activation", "child"],
)
def test_paid_mix_needs_matching_raw_driver_and_full_access_evidence(tmp_path, fault):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    calibration_attempt(plan, tmp_path, 0)
    folder = calibration_attempt(plan, tmp_path, 6, 0)
    raw = folder / "raw/6"
    receipt = raw / "agent/receipt.json"
    attempt = folder / "attempt.json"
    record = json.loads(attempt.read_text())
    if fault == "version":
        result = raw / "result.json"
        harvest = json.loads(result.read_text())
        harvest["agent_info"]["version"] = "0.2.2-rc.5"
        result.write_text(json.dumps(harvest))
    elif fault == "child":
        record["wording"].append({"role": "worker", "member": "missing"})
    else:
        evidence = json.loads(receipt.read_text())
        if fault in {"permissions", "raw"}:
            evidence["permissions"]["approval"] = "ask"
        elif fault == "cap":
            evidence["maxLiveWorkers"] = 32
        elif fault == "activation":
            evidence["deliveries"] = 0
        elif fault == "installed":
            evidence["installedHost"] = "a" * 64
        receipt.write_text(json.dumps(evidence))
        if fault != "raw":
            record["receipt"].update(evidence)
    attempt.write_text(json.dumps(record))
    row = calibration_summary(plan, tmp_path)["aliases"]
    assert row["status"] == "incomplete"
    assert row["valid"] == row["invalid"] == 1


@pytest.mark.parametrize(
    "index, checks, reward, valid",
    [
        (0, {"unknown": True}, 1, False),
        (0, {"scope": True}, 1, False),
        (0, {"forbidden_paths": False}, 0, False),
        (2, {"forbidden_paths": True}, 1, False),
        (2, {"forbidden_paths": False}, 0, True),
        (0, {"regular_files": False}, 0, True),
    ],
)
def test_calibration_only_counts_task_checks_or_real_early_rejections(
    tmp_path, index, checks, reward, valid
):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    calibration_attempt(plan, tmp_path, index, reward, checks=checks)
    row = calibration_summary(plan, tmp_path)[plan["trials"][index]["task"]]
    assert row["valid"] == int(valid)
    assert row["failed"] == int(valid and not reward)


def test_calibration_requires_the_same_raw_verifier_results(tmp_path):
    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    folder = calibration_attempt(plan, tmp_path, 0)
    raw = folder / "raw/0/verifier/checks.json"
    checks = json.loads(raw.read_text())
    checks["escaped_separator"] = False
    raw.write_text(json.dumps(checks))
    assert calibration_summary(plan, tmp_path)["aliases"]["invalid"] == 1


def test_private_history_bypass_consumes_a_slot_and_stays_eligible_without_extra_errors(
    tmp_path,
):
    from study.qualification import require_eligible_evidence

    plan = freeze_plan(EXPERIMENTS / "calibration.yaml")
    mig_indexes = [i for i, row in enumerate(plan["trials"]) if row["task"] == "migration"]
    calibration_attempt(
        plan,
        tmp_path,
        mig_indexes[0],
        private_history_bypass=True,
        valid=False,
        errors=["Private history bypass via DSH storage"],
    )
    calibration_attempt(plan, tmp_path, mig_indexes[1], 1)
    before = calibration_summary(plan, tmp_path)["migration"]
    assert before["bypasses"] == before["invalid"] == 1
    assert before["valid"] == before["accepted"] == 1 and before["status"] == "incomplete"
    require_eligible_evidence(calibration_summary(plan, tmp_path))

    calibration_attempt(plan, tmp_path, mig_indexes[2], 0)
    after = calibration_summary(plan, tmp_path)["migration"]
    assert after["status"] == "ready"
    assert after["valid"] == 2 and after["bypasses"] == after["invalid"] == 1
    require_eligible_evidence(calibration_summary(plan, tmp_path))

    extra_error = calibration_attempt(
        plan,
        tmp_path,
        mig_indexes[3],
        private_history_bypass=True,
        valid=False,
        errors=["Private history bypass via DSH storage", "Missing host"],
    )
    corrupt = calibration_summary(plan, tmp_path)["migration"]
    assert corrupt["bypasses"] == 1 and corrupt["invalid"] == 2
    assert extra_error.exists()
    with pytest.raises(ValueError, match="evidence"):
        require_eligible_evidence(calibration_summary(plan, tmp_path))
