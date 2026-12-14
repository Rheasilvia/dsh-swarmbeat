import shutil

import pytest

from study.selfcheck import TASKS, grade


@pytest.mark.parametrize(
    ("change", "miss"),
    [
        ("{ ...r, destination: r.destination ?? 'id:' + r.id }", "destination_keys"),
        (
            "r.attempt >= 2 ? { ...r, retryAfter: undefined } : r",
            "destination_cooldown",
        ),
        ("{ ...r, expiresAt: undefined }", "rescheduled_deadlines"),
        (
            "records.some(o => o.id === r.id && o.destination !== r.destination)"
            " ? { ...r, id: r.id + ':' + r.destination } : r",
            "cooldown_replay",
        ),
    ],
)
def test_replay_grade_detects_partial_queue_fixes(tmp_path, change, miss):
    task = shutil.copytree(TASKS / "multi-turn/retry", tmp_path / "retry")
    queue = task / "solution/queue.ts"
    original = queue.read_text().replace("planRetries", "schedule")
    queue.write_text(
        original
        + f"""
export function planRetries(records, through) {{
  return schedule(records.map(r => ({change})), through)
}}
"""
    )
    reward, checks = grade(task, "oracle")
    assert reward == 0
    assert checks["retained_header"] and checks["retry_after"]
    assert not checks[miss]
