from study.report import paired_results


def test_pair_report_counts_absent_cells_and_preserves_failed_attempt_costs():
    def cell(arm, block, score):
        return {
            "task": "ledger", "block": block, "prompt": arm, "config": "standard",
            "build": "corrected", "accepted": score, "seconds_to_accept": 4 if score else None,
            "attempts": [] if score is None else [
                {"accepted": None, "spend_usd": 0.2, "missed_checks": []},
                {"accepted": score, "spend_usd": 0.1,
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
    assert not result["qualifies"]
    assert result["regressions"] == [{"task": "ledger", "check": "refunds", "blocks": ["1", "2"]}]
