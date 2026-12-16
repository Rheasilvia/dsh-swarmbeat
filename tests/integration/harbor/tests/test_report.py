import json
from pathlib import Path

import pytest

from runner.plan import freeze_plan

ROOT = Path(__file__).resolve().parents[1]


def attempt(plan, folder, index, status="finished", reward=1):
    folder.mkdir()
    trial = folder.name
    row = plan["trials"][index]
    valid = status in ("finished", "stalled_without_done")
    result = {
        "key": row["key"],
        "attempt_id": trial,
        "trial_id": trial,
        "harbor_id": f"raw-{trial}",
        "track": "A",
        "verifier": "separate",
        "valid": valid,
        "reward": reward if valid else None,
        "driver_exit": status,
        "elapsed_seconds": 4,
        "calls": 1,
        "checks": {"contract": bool(reward)} if valid else {},
        "usage": [
            {
                "prompt_cache_hit_tokens": 60,
                "prompt_cache_miss_tokens": 40,
                "prompt_tokens": 100,
                "completion_tokens": 5,
                "nano_usd": 18360,
            }
        ],
        "spend_usd": 0.00001836,
        "receipt": {
            "members": ["coordinator"],
            "activeWorkers": [],
            "private": "DO-NOT-REPORT",
        },
        "errors": ["DO-NOT-REPORT"],
    }
    raw = folder / "raw" / trial
    raw.mkdir(parents=True)
    (raw / "result.json").write_text(
        json.dumps(
            {
                "id": f"raw-{trial}",
                "trial_name": trial,
                "task_name": row["task"],
                "verifier_environment_mode": "separate",
                "verifier_result": {"rewards": {"reward": reward}},
                "exception_info": None if valid else {"type": "terminated"},
            }
        )
    )
    (folder / "plan.json").write_text(json.dumps(plan))
    (folder / "attempt.json").write_text(json.dumps(result))
    return folder


def test_report_keeps_retries_costs_missing_cells_and_separate_arms(tmp_path):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/pilot.yaml")
    records = [
        attempt(plan, tmp_path / "stopped", 0, "budget_aborted"),
        attempt(plan, tmp_path / "again", 0),
        attempt(plan, tmp_path / "candidate", 1, "stalled_without_done", 0),
    ]
    report = build_report(plan, records)
    assert "DO-NOT-REPORT" not in json.dumps(report)
    assert report["plan_id"] == plan["plan_id"]
    assert report["track"] == "A" and report["verifier"] == "separate"
    assert len(report["missing"]) == 34 and len(report["incomplete_blocks"]) == 17
    baseline, candidate = report["cells"][:2]
    assert baseline["key"] == plan["trials"][0]["key"]
    assert [r["harbor_id"] for r in baseline["attempts"]] == [
        "raw-stopped",
        "raw-again",
    ]
    assert baseline["attempts"][0]["driver_exit"] == "budget_aborted"
    assert baseline["accepted"] and baseline["seconds_to_accept"] == 8
    assert candidate["accepted"] is False
    assert candidate["attempts"][0]["missed_checks"] == ["contract"]
    assert candidate["attempts"][0]["driver_exit"] == "stalled_without_done"
    left, right = report["policies"]
    assert left["prompt"] == "shipped" and right["prompt"] == "handoff"
    assert left["cost_per_accepted_usd"] == 0.00003672
    assert right["cost_per_accepted_usd"] is None
    assert left["cache_hit_ratio"] == 0.6


def test_incomplete_usage_hides_unit_cost_but_keeps_every_paid_reservation(tmp_path):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/delegation.yaml")
    failed = attempt(plan, tmp_path / "first", 0, "provider_error")
    paid = attempt(plan, tmp_path / "second", 0)
    path = failed / "attempt.json"
    data = json.loads(path.read_text())
    data.update(
        usage=[*data["usage"], None], calls=2, spend_usd=None, reserved_usd=0.3049152
    )
    path.write_text(json.dumps(data))
    policy = build_report(plan, [failed, paid])["policies"][0]
    assert policy["accepted"] == 1 and policy["invalid"] == 1
    assert (
        policy["known_spend_usd"] == 0.00003672 and policy["reserved_usd"] == 0.3049152
    )
    assert policy["cost_per_accepted_usd"] is policy["cache_hit_ratio"] is None


@pytest.mark.parametrize(
    "manifest, workspace_edits, repeated, unauthorized",
    [("delegation", 1, 2, 1), ("calibration", None, None, 1), ("calibration", 0, 1, 0)],
)
def test_report_counts_participating_historical_workers_and_observed_actions(
    tmp_path, manifest, workspace_edits, repeated, unauthorized
):
    from runner.report import build_report

    plan = freeze_plan(ROOT / f"experiments/{manifest}.yaml")
    trial = attempt(plan, tmp_path / "trial", 0)
    path = trial / "attempt.json"
    data = json.loads(path.read_text())
    telemetry = {
        "empty_read_board_polls": 2,
        "park_guard_triggers": 3,
        "unaddressed_post_guards": 1,
        "coordinator_file_edits": 1,
        "max_tokens_truncations": 2,
        "runtime_storage_reads": 4,
    }
    if workspace_edits is not None:
        telemetry["coordinator_workspace_edits"] = workspace_edits
    if repeated is not None:
        telemetry["repeated_investigation"] = repeated
    data["receipt"].update(
        history={"members": ["coordinator", "prior", "inactive"]},
        members=["coordinator", "prior", "inactive", "new", "copy", "watcher"],
        activeWorkers=["prior", "new", "copy"],
        workers=[
            {"role": "worker", "name": "prior", "fork_of": None},
            {"role": "worker", "name": "inactive", "fork_of": None},
            {"role": "worker", "name": "new", "fork_of": None},
            {
                "role": "verifier",
                "name": "copy",
                "fork_of": "prior",
                "inheritedEventCount": 26,
                "sourcePrefixSize": 26,
                "samePrefix": True,
            },
            {"role": "monitor", "name": "watcher", "fork_of": None},
        ],
        telemetry=telemetry,
    )
    path.write_text(json.dumps(data))
    report = build_report(plan, [trial])
    attempt_row = report["cells"][0]["attempts"][0]
    behavior = attempt_row["behavior"]
    assert behavior["spawned_workers"] == 2 and behavior["reused_workers"] == 1
    assert behavior["cold_starts"] == 1 and behavior["forks"] == 1
    assert behavior["fork_points"] == [26]
    assert (
        behavior["empty_read_board_polls"] == 2 and behavior["park_guard_triggers"] == 3
    )
    assert behavior["unaddressed_post_guards"] == 1
    assert behavior["max_tokens_truncations"] == 2
    assert behavior["runtime_storage_reads"] == 4
    assert behavior["coordinator_workspace_edits"] == workspace_edits
    assert behavior["repeated_investigation"] == repeated
    assert behavior["unauthorized_coordinator_edits"] == unauthorized
    assert attempt_row["checks_total"] == len(data["checks"])
    assert attempt_row["checks_passed"] == sum(1 for v in data["checks"].values() if v)
    assert report["cells"][0]["category"] == plan["suite"]["tasks"][0]["category"]
    assert report["policies"][0]["worker_distribution"] == {"2": 1}
    policy_behavior = report["policies"][0]["behavior"]
    assert policy_behavior["unaddressed_post_guards"] == 1
    assert policy_behavior["max_tokens_truncations"] == 2
    assert policy_behavior["runtime_storage_reads"] == 4
    assert policy_behavior["storage_access_trials"] == 1
    assert policy_behavior["bypasses"] == 0


def test_report_rejects_duplicate_raw_ids_and_mixed_tracks(tmp_path):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/pilot.yaml")
    trial = attempt(plan, tmp_path / "trial", 0)
    with pytest.raises(ValueError, match="Duplicate"):
        build_report(plan, [trial, trial])
    result = trial / "raw/trial/result.json"
    raw = json.loads(result.read_text())
    result.write_text(json.dumps({**raw, "id": "another"}))
    with pytest.raises(ValueError, match="Raw trial"):
        build_report(plan, [trial])
    result.write_text(json.dumps({**raw, "verifier_environment_mode": "shared"}))
    with pytest.raises(ValueError, match="Raw trial"):
        build_report(plan, [trial])
    record = trial / "attempt.json"
    record.write_text(json.dumps({**json.loads(record.read_text()), "track": "B"}))
    with pytest.raises(ValueError, match="track"):
        build_report(plan, [trial])


def test_cli_writes_sanitized_report_for_one_frozen_plan(tmp_path):
    import subprocess
    import sys

    manifest = ROOT / "experiments/delegation.yaml"
    plan = freeze_plan(manifest)
    trial = attempt(plan, tmp_path / "trial", 0)
    output = tmp_path / "public.json"
    result = subprocess.run(
        [sys.executable, "-m", "runner", "report", manifest, trial, "--output", output],
        cwd=ROOT,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == json.loads(output.read_text())
    assert "DO-NOT-REPORT" not in result.stdout


def test_report_excludes_contradictory_raw_reward_and_untrusted_telemetry(tmp_path):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/delegation.yaml")
    trial = attempt(plan, tmp_path / "trial", 0)
    path = trial / "attempt.json"
    data = json.loads(path.read_text())
    data["reward"] = 0
    data["receipt"]["telemetry"] = {"park_guard_triggers": "DO-NOT-REPORT"}
    path.write_text(json.dumps(data))
    report = build_report(plan, [trial])
    assert report["cells"][0]["accepted"] is None
    assert "DO-NOT-REPORT" not in json.dumps(report)


def test_report_refuses_scripted_results_with_unbilled_live_attempts(tmp_path):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/delegation.yaml")
    scripted = attempt(plan, tmp_path / "offline", 0)
    aborted = attempt(plan, tmp_path / "aborted", 0, "budget_aborted")
    for folder, fields in [(scripted, {}), (aborted, {"mode": "live"})]:
        path = folder / "attempt.json"
        data = json.loads(path.read_text())
        data.update(usage=[], spend_usd=None, **fields)
        path.write_text(json.dumps(data))
    with pytest.raises(ValueError, match="mode"):
        build_report(plan, [scripted, aborted])
    assert build_report(plan, [scripted])["mode"] == "scripted"
    assert build_report(plan, [aborted])["mode"] == "live"


@pytest.mark.parametrize(
    "fault",
    [
        {"total_tokens": 107},
        {"completion_tokens": 8193, "total_tokens": 8293, "nano_usd": 9843960},
        {
            "prompt_tokens": 1000001,
            "prompt_cache_miss_tokens": 999941,
            "total_tokens": 1000006,
            "nano_usd": 299988660,
        },
        {"nano_usd": 1},
    ],
)
def test_report_hides_cost_and_cache_ratios_for_invalid_charges(tmp_path, fault):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/delegation.yaml")
    folder = attempt(plan, tmp_path / "one", 0)
    path = folder / "attempt.json"
    data = json.loads(path.read_text())
    data["usage"][0].update(fault)
    data["spend_usd"] = data["usage"][0]["nano_usd"] / 1e9
    path.write_text(json.dumps(data))
    policy = build_report(plan, [folder])["policies"][0]
    assert policy["known_spend_usd"] == 0
    assert policy["cost_per_accepted_usd"] is policy["cache_hit_ratio"] is None


def test_factorial_interaction_uses_only_complete_matched_blocks(tmp_path):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/pilot.yaml")
    plan["design"] = "factorial"
    base = plan["baseline"]["build"]
    plan["variants"]["build"]["candidate"] = {"archive_sha256": "1" * 64}
    plan["trials"] = [
        {
            **plan["trials"][0],
            "prompt": p,
            "build": b,
            "block": block,
            "key": f"{block}/{p}/{b}",
        }
        for block in ("complete", "partial")
        for p in ("shipped", "handoff")
        for b in (base, "candidate")
    ]
    rows = [
        attempt(plan, tmp_path / str(i), i, reward=reward)
        for i, reward in enumerate([0, 1, 1, 1, 1, 0, 0])
    ]
    report = build_report(plan, rows)
    assert report["incomplete_blocks"] == ["partial"]
    assert report["interactions"] == [
        {
            "config": "standard",
            "prompts": ["shipped", "handoff"],
            "builds": [base, "candidate"],
            "complete_blocks": 1,
            "prompt_effect_by_build": {base: 1, "candidate": 0},
            "build_effect_by_prompt": {"shipped": 1, "handoff": 0},
            "acceptance_interaction": -1,
        }
    ]


def test_report_tracks_bypasses_and_preserves_none_when_storage_telemetry_absent(
    tmp_path,
):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/delegation.yaml")
    older = attempt(plan, tmp_path / "older", 0)
    older_report = build_report(plan, [older])
    assert older_report["policies"][0]["behavior"]["storage_access_trials"] is None
    assert older_report["policies"][0]["behavior"]["bypasses"] == 0

    bypassed = attempt(plan, tmp_path / "bypassed", 0)
    path = bypassed / "attempt.json"
    data = json.loads(path.read_text())
    data["private_history_bypass"] = True
    data["receipt"]["telemetry"] = {"runtime_storage_reads": 0}
    path.write_text(json.dumps(data))

    clean = attempt(plan, tmp_path / "clean", 0)
    clean_path = clean / "attempt.json"
    clean_data = json.loads(clean_path.read_text())
    clean_data["receipt"]["telemetry"] = {"runtime_storage_reads": 2}
    clean_path.write_text(json.dumps(clean_data))

    combined = build_report(plan, [bypassed, clean])
    attempts = combined["cells"][0]["attempts"]
    assert attempts[0]["accepted"] is None and attempts[0]["private_history_bypass"] is True
    assert attempts[1]["accepted"] is True and attempts[1]["private_history_bypass"] is False
    behavior = combined["policies"][0]["behavior"]
    assert behavior["runtime_storage_reads"] == 2
    assert behavior["storage_access_trials"] == 1
    assert behavior["bypasses"] == 1


@pytest.mark.parametrize(
    "evidence,verified",
    [
        ({"samePrefix": True, "seeded": True, "sourcePrefixSize": 26}, 1),
        ({"samePrefix": False, "seeded": True, "sourcePrefixSize": 27}, 0),
        ({"samePrefix": True, "seeded": False, "sourcePrefixSize": 26}, 0),
        ({"samePrefix": None, "seeded": True, "sourcePrefixSize": None}, None),
        ({}, None),
    ],
)
def test_report_distinguishes_missing_from_negative_fork_evidence(
    tmp_path, evidence, verified
):
    from runner.report import build_report

    plan = freeze_plan(ROOT / "experiments/delegation.yaml")
    folder = attempt(plan, tmp_path / "trial", 0)
    path = folder / "attempt.json"
    data = json.loads(path.read_text())
    data["receipt"]["workers"] = [
        {
            "name": "copy",
            "role": "worker",
            "fork_of": "prior",
            "inheritedEventCount": 26,
            **evidence,
        }
    ]
    path.write_text(json.dumps(data))
    report = build_report(plan, [folder])
    assert report["cells"][0]["attempts"][0]["behavior"]["verified_forks"] == verified
