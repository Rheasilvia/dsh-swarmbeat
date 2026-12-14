from study.report import paired_results


def test_pair_report_counts_absent_cells_and_preserves_failed_attempt_costs():
    def cell(arm, block, score):
        return {
            "task": "ledger", "category": "independent", "block": block,
            "prompt": arm, "config": "standard", "build": "corrected",
            "accepted": score, "seconds_to_accept": 4 if score else None,
            "attempts": [] if score is None else [
                {"accepted": None, "spend_usd": 0.2, "missed_checks": [],
                 "checks_passed": 0, "checks_total": 0},
                {"accepted": score, "spend_usd": 0.1,
                 "checks_passed": 3 if score else 2, "checks_total": 3,
                 "missed_checks": ["refunds"] if not score else []},
            ],
        }
    report = dict(host="0.3.0-rc.1", model="deepseek-flash", track="A", verifier="separate",
                  cells=[cell(arm, str(i), score) for i in range(3)
                         for arm, score in (("shipped", True), ("handoff", False if i else None))])
    result = paired_results(report, "shipped")
    assert result["pairs"] == {"baseline_only": 2, "incomplete": 1}
    assert result["shipped"]["cost_per_accepted"] == 0.3
    assert result["handoff"]["cost_per_accepted"] is None
    assert result["categories"]["independent"]["shipped"]["critical_check_pass_rate"] == 1.0
    assert result["categories"]["independent"]["handoff"]["missed_checks"] == {"refunds": 2}
    assert not result["qualifies"]
    assert result["regressions"] == [{"task": "ledger", "check": "refunds", "blocks": ["1", "2"]}]


def test_pair_report_supports_build_comparisons_and_track_b():
    def cell(build, block, score):
        return {
            "task": "swe-1", "category": None, "block": block,
            "prompt": "shipped", "config": "standard", "build": build,
            "accepted": score, "seconds_to_accept": 5 if score else None,
            "attempts": [
                {"accepted": score, "spend_usd": 0.1,
                 "checks_passed": int(score), "checks_total": 1,
                 "missed_checks": [] if score else ["reward"]},
            ],
        }

    report = dict(
        host="0.3.0-rc.1",
        model="deepseek-flash",
        track="B",
        verifier="shared",
        cells=[
            cell(build, f"b{i}", score)
            for i in range(2)
            for build, score in (("shipped", i == 0), ("refined", True))
        ],
    )
    result = paired_results(report, "shipped", axis="build")
    assert result["pairs"] == {"both": 1, "candidate_only": 1}
    assert result["refined"]["accepted"] == 2
    assert result["categories"]["swe-1"]["shipped"]["critical_check_pass_rate"] == 0.5
    assert result["qualifies"]


def test_main_accepts_track_b_and_detects_build_axis(tmp_path, monkeypatch, capsys):
    import json
    import sys
    import study.report as report_cli
    import runner.report as runner_report

    plan = {
        "design": "paired",
        "suite": {"track": "B", "id": "track-b", "verifier": "shared"},
        "baseline": {"prompt": "shipped", "config": "standard", "build": "shipped"},
        "variants": {
            "prompt": {"shipped": {}},
            "config": {"standard": {}},
            "build": {"shipped": {}, "refined": {}},
        },
    }
    raw_report = {
        "host": "0.3.0-rc.1",
        "model": "deepseek-flash",
        "track": "B",
        "verifier": "shared",
        "cells": [
            {
                "task": "swe-1",
                "category": None,
                "block": "b0",
                "prompt": "shipped",
                "config": "standard",
                "build": build,
                "accepted": build == "refined",
                "seconds_to_accept": 5 if build == "refined" else None,
                "attempts": [
                    {
                        "accepted": build == "refined",
                        "spend_usd": 0.1,
                        "checks_passed": int(build == "refined"),
                        "checks_total": 1,
                        "missed_checks": [] if build == "refined" else ["reward"],
                    }
                ],
            }
            for build in ("shipped", "refined")
        ],
    }
    output = tmp_path / "report.json"
    attempt_dir = tmp_path / "attempt"
    attempt_dir.mkdir()
    monkeypatch.setattr(report_cli, "freeze_plan", lambda _path: plan)
    monkeypatch.setattr(runner_report, "build_report", lambda _plan, _dirs: dict(raw_report))
    monkeypatch.setattr(
        sys,
        "argv",
        ["study.report", str(tmp_path / "manifest.yaml"), str(attempt_dir), "--output", str(output)],
    )
    report_cli.main()
    written = json.loads(output.read_text())
    printed = json.loads(capsys.readouterr().out)
    assert written["screening"] == printed
    assert printed["pairs"] == {"candidate_only": 1}
    assert printed["refined"]["accepted"] == 1
    assert printed["qualifies"]
