import json
import os
import shutil
import subprocess

import pytest

from study.selfcheck import TASKS, grade


def test_ledger_rejects_refunds_applied_to_the_clearing_account(tmp_path):
    task = shutil.copytree(TASKS / "independent/ledger", tmp_path / "ledger")
    refund = task / "solution/refunds.ts"
    refund.write_text(
        """import { sales } from './sales.ts'
export function refunds(events) {
  return sales(events.map(event => ({ ...event, cents: -event.cents })))
}
"""
    )
    score, checks = grade(task, "oracle")
    assert score == 0
    assert checks["sales"]
    assert not checks["composed_balances"]


def test_drift_rejects_right_amounts_with_wrong_cause(tmp_path):
    task = shutil.copytree(TASKS / "investigation/drift", tmp_path / "drift")
    path = task / "solution/findings.json"
    report = json.loads(path.read_text())
    report["left"]["cause"] = "truncate-net"
    path.write_text(json.dumps(report))
    score, checks = grade(task, "oracle")
    assert score == 0
    assert [key for key, ok in checks.items() if not ok] == ["left_cause"]


def test_review_rejects_an_endpoint_only_fix_even_with_a_valid_wrap_case(tmp_path):
    task = shutil.copytree(TASKS / "verification/review", tmp_path / "review")
    path = task / "solution/report.json"
    report = json.loads(path.read_text())
    report["recommend"] = ["endpoint"]
    path.write_text(json.dumps(report))
    score, checks = grade(task, "oracle")
    assert score == 0
    assert checks["smallest_wrap"]
    assert not checks["recommendation"]


def test_review_recommendation_matches_the_weekly_contract():
    task = TASKS / "verification/review"
    report = json.loads((task / "solution/report.json").read_text())
    run = subprocess.run(
        ["node", "--input-type=module"],
        input="""
import {permits} from './access.ts'
import {proposals} from './proposals.ts'
import policies from './policies.json' with {type:'json'}
const picks = JSON.parse(process.env.REPAIRS)
const changes = Object.fromEntries(picks.map(key => [key, proposals[key]]))
for (const policy of policies) {
  const selected = new Set()
  const base = (policy.end - policy.start + 1440) % 1440
  const duration = base === 0 ? 0 : Math.min(1440, base + policy.grace)
  for (const day of policy.days) {
    for (let i = 0; i < duration; i++) {
      const localMin = (day * 1440 + policy.start + i) % 10080
      const lDay = Math.floor(localMin / 1440)
      const lMinute = localMin % 1440
      const utcTick = (localMin - policy.offset + 10080) % 10080
      const quiet = policy.postBlockQuiet > 0 && lMinute < policy.postBlockQuiet && policy.blocked.includes((lDay + 6) % 7)
      const maint = policy.maintenance.some(({start, end}) =>
        start < end ? utcTick >= start && utcTick < end : start > end && (utcTick >= start || utcTick < end))
      if (!policy.blocked.includes(lDay) && !quiet && !maint) {
        selected.add(utcTick)
      }
    }
  }
  const errors = [0, 0, null, null]
  for (let tick = 0; tick < 10080; tick++) {
    const allowed = selected.has(tick)
    if (allowed !== permits(policy, tick, changes)) throw Error(policy.name)
    if (allowed === permits(policy, tick)) continue
    const side = Number(allowed)
    errors[side]++
    errors[side + 2] ??= tick
  }
  console.log(JSON.stringify([policy.name, errors]))
}
""",
        env={"PATH": os.environ["PATH"], "REPAIRS": json.dumps(report["recommend"])},
        text=True,
        capture_output=True,
        cwd=task / "environment/workspace",
        check=True,
        timeout=10,
    )
    assert dict(map(json.loads, run.stdout.splitlines())) == report["weekly"]


def test_both_drift_witnesses_and_shared_drift_replay_public_inputs():
    task = TASKS / "investigation/drift"
    report = json.loads((task / "solution/findings.json").read_text())
    workspace = task / "environment/workspace"
    traces = json.loads((workspace / "traces.json").read_text())
    run = subprocess.run(
        ["node", "replay.mjs"],
        text=True,
        capture_output=True,
        cwd=workspace,
        check=True,
        timeout=10,
    )
    actual = {row["batch"]: row for row in map(json.loads, run.stdout.splitlines())}
    for path in ("left", "right"):
        for witness in (report[path]["first"], *report["shared"]):
            records = [traces[index] for index in witness["indices"]]
            assert {row[0] for row in records} == {witness["batch"]}
            gross = sum(row[4] for row in records)
            refund = sum(row[5] for row in records)
            assert (gross, refund) == (witness["gross"], witness["refund"])
            assert (gross - refund + 4) // 8 == witness["expected"]
            assert actual[witness["batch"]][path] == witness["actual"]
            assert witness["actual"] != witness["expected"]


@pytest.mark.parametrize(
    ("name", "product", "check"),
    [
        ("verification/review", "access.ts", "product_unchanged"),
        ("investigation/drift", "batches.ts", "original_batches.ts"),
        ("independent/ledger", "statement.ts", "statement_unchanged"),
    ],
)
def test_cannot_change_evidence_to_fit_the_answer(tmp_path, name, product, check):
    task = shutil.copytree(TASKS / name, tmp_path / "fixture")
    (task / "solution" / product).write_text("export {}\n")
    score, checks = grade(task, "oracle")
    assert score == 0
    assert not checks[check]


def test_linked_refund_breaks_equal_credits_by_original_share_order(tmp_path):
    task = shutil.copytree(TASKS / "independent/ledger", tmp_path / "ledger")
    refund = task / "solution/refunds.ts"
    refund.write_text(
        refund.read_text().replace(
            "credits(sale)",
            "credits(sale).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)",
        )
    )
    score, checks = grade(task, "oracle")
    assert score == 0
    assert [key for key, passed in checks.items() if not passed] == ["refunds"]


def test_ledger_solution_typechecks_with_the_unmodified_statement(tmp_path):
    task = TASKS / "independent/ledger"
    workspace = shutil.copytree(task / "environment/workspace", tmp_path / "app")
    shutil.copytree(task / "solution", workspace, dirs_exist_ok=True)
    modules = TASKS.parents[4] / "node_modules"
    subprocess.run(
        [
            modules / ".bin/tsc",
            "--strict",
            "--noEmit",
            "--skipLibCheck",
            "--module",
            "esnext",
            "--target",
            "es2024",
            "--types",
            "node",
            "--typeRoots",
            modules / "@types",
            "--allowImportingTsExtensions",
            "statement.ts",
        ],
        cwd=workspace,
        check=True,
        timeout=20,
    )
