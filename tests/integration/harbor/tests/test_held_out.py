import json
from collections import Counter, defaultdict
from pathlib import Path

import pytest

from runner.history import fixture_history
from runner.plan import fixture_digest, freeze_plan
from study.replay import scripted
from study.schedule import validate_output
from study.selfcheck import TASKS, grade, selfcheck


ROOT = Path(__file__).resolve().parents[1]
HELD_OUT = TASKS.parent / "held-out"


@pytest.mark.parametrize(
    "category, name, constraint",
    [
        ("follow-up", "routes", "router_tag"),
        ("handoff", "flags", "legacy_tag"),
        ("independent", "invoices", "credit_cap"),
        ("investigation", "caches", "audit_tag"),
        ("multi-turn", "limiter", "retained_header"),
        ("verification", "quotas", "product_unchanged"),
    ],
)
def test_held_out_hidden_checks_and_history_fixtures(
    category: str, name: str, constraint: str
):
    task = HELD_OUT / category / name
    assert (task / "instruction.md").is_file()
    assert (task / "environment/Dockerfile").is_file()
    history = fixture_history(task)
    assert history["phase"] in {"none", "pre", "post"}
    verified = selfcheck(task, fixture_digest(task))
    assert verified.critical == constraint
    score, checks = grade(task, "oracle")
    assert score == 1 and all(checks.values())
    assert grade(task, "nop")[0] == 0
    score, checks = grade(task, "missing")
    assert score == 0
    assert [key for key, ok in checks.items() if not ok] == [constraint]


def test_held_out_experiment_locks_six_categories_and_schedule_output(
    tmp_path: Path, monkeypatch
):
    plan = freeze_plan(ROOT / "experiments/held-out.yaml")
    assert plan["suite"]["track"] == "A"
    assert plan["suite"]["id"] == "held-out"
    assert len(plan["trials"]) == 36
    order = defaultdict(list)
    for row in plan["trials"]:
        order[row["block"]].append(row["prompt"])
    assert len(order) == 18
    assert Counter(map(tuple, order.values())) == {
        ("shipped", "handoff"): 9,
        ("handoff", "shipped"): 9,
    }
    tasks = plan["suite"]["tasks"]
    assert len(tasks) == len({task["category"] for task in tasks}) == 6
    for task in tasks:
        assert task["split"] == "held-out"
        path = HELD_OUT / task["category"] / task["id"]
        assert fixture_digest(path) == task["sha256"]
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    assert validate_output(plan, tmp_path) == tmp_path / "held-out"


def test_held_out_scripted_replay_rejects_nonzero_verifier_reward(tmp_path: Path):
    plan = freeze_plan(ROOT / "experiments/held-out.yaml")
    row = plan["trials"][0]
    attempt_dir = tmp_path / "0"
    attempt_dir.mkdir(parents=True)
    (attempt_dir / "plan.json").write_text(json.dumps(plan))
    (attempt_dir / "attempt.json").write_text(
        json.dumps(
            {
                "mode": "scripted",
                "valid": True,
                "key": row["key"],
                "finished": True,
                "reward": 1,
                "usage": [],
            }
        )
    )
    with pytest.raises(ValueError, match="Verifier accepted incorrect output"):
        scripted((plan, 0, tmp_path / "archive.tgz", tmp_path))
