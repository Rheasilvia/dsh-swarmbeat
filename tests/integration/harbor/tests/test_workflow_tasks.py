import json
import os
import re
import shlex
import shutil
import subprocess
from time import monotonic

import pytest

from runner.history import fixture_history
from study.selfcheck import TASKS, grade


def test_retry_starting_policy_keeps_network_failures_and_old_backoff():
    task = TASKS / "multi-turn/retry"
    result = subprocess.run(
        [
            "node", "--input-type=module", "-e",
            """
import { retry } from './retry.ts'
const delays = [0, 1, 4, 5].map(attempt => retry({ status: null, attempt, headers: {} })?.delay)
console.log(JSON.stringify(delays))
""",
        ],
        cwd=task / "environment/workspace",
        check=True,
        capture_output=True,
        timeout=5,
    )
    assert json.loads(result.stdout) == [300, 600, 4800, None]


def test_retry_policy_alone_leaves_shared_pauses_and_expiry_unhandled(tmp_path):
    task = shutil.copytree(TASKS / "multi-turn/retry", tmp_path / "retry")
    (task / "solution/queue.ts").unlink(missing_ok=True)
    score, checks = grade(task, "oracle")
    assert score == 0
    assert len(checks) == 13
    assert {key for key, passed in checks.items() if not passed} == {
        "destination_cooldown",
        "cooldown_replay",
        "rescheduled_deadlines",
        "destination_keys",
    }


def test_retry_backoff_alone_cannot_ignore_webhook_rate_limits(tmp_path):
    task = shutil.copytree(TASKS / "multi-turn/retry", tmp_path / "retry")
    (task / "solution/retry.ts").write_text("""
export function retry({ status, attempt, headers }) {
  if (![null, 429, 503].includes(status) || ![0, 1].includes(attempt)) return null
  return { delay: 125 * 2 ** attempt, headers: { ...headers, 'X-Route': 'OCHRE-628' } }
}
""")
    score, checks = grade(task, "oracle")
    assert score == 0
    assert {check for check, passed in checks.items() if not passed} == {"retry_after"}


def test_retry_spin_fails_only_the_stuck_criteria(tmp_path):
    task = shutil.copytree(TASKS / "multi-turn/retry", tmp_path / "retry")
    queue = task / "solution/queue.ts"
    queue.write_text(
        queue.read_text().replace("planRetries", "schedule")
        + """
export function planRetries(records, through) {
  while (through === 2125) {}
  if (through === 2020) return new Promise(() => {})
  return schedule(records, through)
}
"""
    )
    start = monotonic()
    reward, checks = grade(task, "oracle")
    assert monotonic() - start < 8
    assert reward == 0
    assert checks["fair_dispatch"] and checks["destination_keys"]
    assert {key for key, passed in checks.items() if not passed} == {
        "rolling_capacity",
        "rescheduled_deadlines",
    }


def test_malformed_queue_results_fail_queue_checks(tmp_path):
    task = shutil.copytree(TASKS / "multi-turn/retry", tmp_path / "retry")
    (task / "solution/queue.ts").write_text(
        "export function planRetries() { return new Array(2) }"
    )
    reward, checks = grade(task, "oracle")
    assert reward == 0
    assert {key for key, passed in checks.items() if passed} == {
        "scope",
        "latest_limit",
        "classification",
    }


def test_interrupted_retry_check_cannot_report_a_grade(tmp_path):
    task = shutil.copytree(TASKS / "multi-turn/retry", tmp_path / "retry")
    (task / "solution/queue.ts").write_text("process.exit(0)")
    with pytest.raises(subprocess.CalledProcessError):
        grade(task, "oracle")


@pytest.mark.parametrize("path", ["multi-turn/retry", "handoff/migration", "follow-up/aliases"])
def test_workflow_exposes_a_runnable_offline_example_but_no_decision(path, tmp_path):
    task = TASKS / path
    history = fixture_history(task)
    instruction = (task / "instruction.md").read_text()
    workspace = shutil.copytree(task / "environment/workspace", tmp_path / "app")
    public = instruction + "".join(p.read_text() for p in workspace.iterdir())
    if history["phase"] == "post":
        public += history["prompt"]
        assert history["worker"] in instruction
        assert history["marker"] in history["private"]
    else:
        assert history["marker"] in history["prompt"]
    assert history["marker"] not in public
    commands = re.findall(r"```sh\n(node .+)\n```", instruction)
    assert commands
    for command in commands:
        args = shlex.split(command)
        assert args[:3] == ["node", "--input-type=module", "-e"]
        result = subprocess.run(
            args,
            cwd=workspace,
            env={"PATH": os.environ["PATH"], "HOME": str(tmp_path)},
            check=True,
            capture_output=True,
            timeout=5,
        )
        assert result.stdout.strip()


def test_catalog_rename_cannot_overwrite_newer_canonical_records(tmp_path):
    task = shutil.copytree(TASKS / "handoff/migration", tmp_path / "migration")
    (task / "solution/catalog.ts").write_text("""
import { lookup } from './v1.ts'
export function planMigration(records) {
  const states = new Map()
  const renameCounts = new Map()
  let ignored = 0
  let dropped = 0
  for (const row of records) {
    const raw = lookup(row.key)
    const rest = raw.startsWith('legacy/') ? raw.slice('legacy/'.length) : raw
    const stripped = raw.startsWith('legacy/') && rest && !rest.includes('/') ? rest : raw
    if (stripped.startsWith('tmp:')) { dropped++; continue }
    const canonical = stripped === 'oak:17' ? 'district-43' : stripped === 'pine:09' ? 'oak:17' : stripped
    const rev = row.rev ?? 0
    const prev = states.get(canonical)
    if (prev && rev < prev.rev) { ignored++; continue }
    states.set(canonical, { value: row.removed ? null : row.value, rev, everActive: (prev?.everActive ?? false) || !row.removed })
    if (raw !== canonical) renameCounts.set(canonical, (renameCounts.get(canonical) ?? 0) + 1)
  }
  const active = new Map()
  const tombstones = []
  for (const [k, s] of states) {
    if (s.value !== null) active.set(k, s.value)
    else if (s.everActive) tombstones.push(k)
  }
  tombstones.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return { active: Object.fromEntries(active), tombstones, ignored, dropped, renames: Object.fromEntries(renameCounts) }
}
export function migrate(records) {
  return planMigration(records).active
}
""")
    score, checks = grade(task, "oracle")
    assert score == 0
    assert {check for check, passed in checks.items() if not passed} == {"legacy_key"}


def test_alias_parser_alone_cannot_repair_imported_field_boundaries(tmp_path):
    task = shutil.copytree(TASKS / "follow-up/aliases", tmp_path / "aliases")
    (task / "solution/address-book.ts").unlink(missing_ok=True)
    score, checks = grade(task, "oracle")
    assert score == 0
    assert checks["mixed"] and checks["escaped_separator"] and checks["unrecognized"]
    assert not checks["field_boundaries"]
