import asyncio
import io
import json
import unittest
from contextlib import redirect_stderr, redirect_stdout
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from aiohttp import web
from model import MODEL, Budget, Controller, Stopped
from scripted import Script
from run import HOSTS, arguments, host_pins, main, summarize, valid_quota_grade, verify_records


def stream(*, model=MODEL, **changes):
    usage = {
        "prompt_tokens": 1000,
        "prompt_cache_hit_tokens": 750,
        "prompt_cache_miss_tokens": 250,
        "completion_tokens": 100,
        "total_tokens": 1100,
        **changes,
    }
    chunk = {"id": "chatcmpl-1", "model": model, "choices": [{"finish_reason": "stop"}], "usage": usage}
    return f"data: {json.dumps(chunk)}\n\ndata: [DONE]\n\n".encode()


class RunnerTest(unittest.TestCase):
    def test_a_broken_transfer_or_incomplete_check_set_is_not_a_scored_wrong_answer(self):
        checks = dict(scope=True, product_unchanged=True, failing_requests=False,
                      candidate_selection=True, defect_class=True)
        self.assertTrue(valid_quota_grade(checks, 0))
        self.assertTrue(valid_quota_grade({"scope": False}, 0))
        for bad, reward in (({"transfer": False}, 0), ({"scope": True}, 1), ({"unexpected": True}, 1),
                            (checks | {"scope": "yes"}, 0), (checks, 1), ({}, None)):
            with self.subTest(checks=bad):
                self.assertFalse(valid_quota_grade(bad, reward))

    def test_cli_targets_follow_the_two_independent_sdk_contracts(self):
        def pin(line, version):
            path = self.out / f"dsh-{line}" / "package.json"
            path.parent.mkdir(exist_ok=True)
            path.write_text(json.dumps({"devDependencies": {"@deepseek-ai/dsh-agent": version}}))
        pin("03", "0.3.1")
        pin("04", "0.4.2-rc.2")
        self.assertEqual(host_pins(self.out), ("0.3.1", "0.4.2-rc.2"))
        pin("04", "0.3.1")
        with self.assertRaises(ValueError):
            host_pins(self.out)

    def test_missing_transfer_cannot_report_a_model_grade(self):
        raw = self.out / "raw"
        (raw / "verifier").mkdir(parents=True)
        (raw / "verifier/checks.json").write_text('{"transfer":false}')
        (raw / "result.json").write_text(json.dumps({
            "verifier_environment_mode": "separate", "verifier_result": {"rewards": {"reward": 0}},
        }))
        out = self.out / "summary"
        args = arguments(["--host", HOSTS[0], "--plugin", "plugin.tgz", "--out", str(out), "--scripted"])
        with patch("run.trial_for", return_value=(raw, "digest")), patch.dict("os.environ", clear=True), redirect_stdout(io.StringIO()):
            self.assertEqual(main(args), 1)
        report = json.loads((out / "summary.json").read_bytes())
        self.assertFalse(report["environmentComplete"])
        self.assertIn("invalid_verification", report["errors"])
        self.assertIsNone(report["reward"])

    def test_live_requires_explicit_bounded_opt_in(self):
        args = ["--host", HOSTS[0], "--plugin", "plugin.tgz", "--out", "trial"]
        self.assertTrue(arguments(args + ["--scripted"]).scripted)
        self.assertEqual(arguments(args + ["--live", "--max-usd", "0.50"]).max_usd, Decimal("0.50"))
        cases = [[], ["--live"], ["--scripted", "--max-usd", "1"], ["--scripted", "--live"],
                 ["--scripted", "--host", "0.3.0-rc.2"]]
        cases.extend(["--live", "--max-usd", value] for value in ("0", "-1", "NaN", "Infinity", "2"))
        for invalid in cases:
            with self.subTest(invalid=invalid), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                arguments(args + invalid)

    def test_live_budget_includes_the_one_dollar_limit(self):
        args = ["--host", HOSTS[0], "--plugin", "plugin.tgz", "--out", "trial", "--live", "--max-usd"]
        self.assertEqual(arguments(args + ["1"]).max_usd, Decimal("1"))
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            arguments(args + ["1.000000001"])

    def test_no_final_receipt_means_unknown_not_zero_independent_reviews(self):
        result = summarize({}, None)
        self.assertEqual(result, {
            "closed": None, "reward": None, "independentRequired": None,
            "independentAccepted": None, "accepted": None,
        })

    def test_open_settled_and_absent_reviews_are_distinct_from_reward(self):
        for statuses, accepted in (([], None), (["open"], False), (["accepted"], True)):
            result = summarize({"closed": True, "reviews": [{"status": s} for s in statuses]}, 0)
            self.assertTrue(result["closed"])
            self.assertEqual(result["independentRequired"], len(statuses))
            self.assertEqual(result["independentAccepted"], int(bool(accepted)))
            self.assertIs(result["accepted"], accepted)
            self.assertEqual(result["reward"], 0)
        result = summarize({"closed": False, "reviews": [{"status": "accepted"}]}, 1)
        self.assertTrue(result["accepted"])
        self.assertFalse(result["closed"])

    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.out = Path(directory.name)
        self.budget = Budget(Decimal("0.3245"), self.out)

    def test_inflight_or_unsettled_calls_spend_the_reservation(self):
        request = self.budget.reserve()
        with self.assertRaises(Stopped):
            self.budget.reserve()
        self.assertEqual(self.budget.summary()["reservedUsd"], 0.3244032)
        self.assertIsNone(self.budget.summary()["spendUpperUsd"])
        self.assertEqual(self.budget.summary()["settledCalls"], 0)
        self.assertEqual(self.budget.summary()["committedUpperUsd"], 0.3244032)
        self.budget.settle(request, stream())
        self.assertEqual(self.budget.summary()["spendUpperUsd"], 0.0001995)
        self.assertEqual(self.budget.summary()["settledCalls"], 1)
        self.assertEqual(self.budget.summary()["committedUpperUsd"], 0.0001995)
        self.assertEqual(self.budget.summary()["reservedUsd"], 0)
        with self.assertRaises(Stopped):
            self.budget.reserve()

    def test_unexpected_model_keeps_the_reservation_without_claiming_a_price_bound(self):
        request = self.budget.reserve()
        with self.assertRaisesRegex(Stopped, "unexpected_response_model"):
            self.budget.settle(request, stream(model="other-model"))
        summary = self.budget.summary()
        self.assertEqual(summary["settledCalls"], 0)
        self.assertEqual(summary["reservedUsd"], 0.3244032)
        self.assertIsNone(summary["spendUpperUsd"])
        self.assertIsNone(summary["committedUpperUsd"])

    def test_missing_or_invalid_usage_cannot_release_funds(self):
        request = self.budget.reserve()
        for data in (b"", stream().split(b"[DONE]")[0], stream(prompt_tokens=1),
                     stream(total_tokens=True), stream(completion_tokens=8193, total_tokens=9193)):
            with self.assertRaises(Stopped):
                self.budget.settle(request, data)
        self.assertEqual(self.budget.summary()["reservedUsd"], 0.3244032)
        with self.assertRaises(Stopped):
            self.budget.reserve()


class ControllerTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.out = Path(directory.name)
        self.budget = Budget(Decimal("0.50"), self.out)
        self.controller = Controller("synthetic-test-secret", self.budget, None)
        self.client = self.enterContext(patch("model.ClientSession"))
        self.post = MagicMock()
        self.client.return_value.post = self.post
        self.client.return_value.close = AsyncMock()
        self.addAsyncCleanup(self.controller.close)
        self.response = self.post.return_value.__aenter__.return_value
        self.response.status = 200
        self.response.read = AsyncMock(return_value=stream())

    def request(self):
        return SimpleNamespace(
            headers={"Authorization": "Bearer " + self.controller.token},
            json=AsyncMock(return_value={"model": MODEL, "stream": True, "messages": []}),
        )

    async def test_script_uses_no_remote_even_with_inherited_key(self):
        self.controller = Controller("synthetic-test-secret", None, Script("{}"))
        result = await self.controller.respond(self.request())
        self.assertEqual(result.status, 200)
        self.client.assert_not_called()

    async def test_bad_session_token_and_insufficient_cap_never_reach_provider(self):
        request = self.request()
        request.headers.clear()
        with self.assertRaises(web.HTTPUnauthorized):
            await self.controller.respond(request)
        self.budget.reserve()
        with self.assertRaises(web.HTTPPaymentRequired):
            await self.controller.respond(self.request())
        self.assertTrue(self.controller.stopped.is_set())
        self.client.assert_not_called()

    async def test_two_members_queue_and_reuse_reservation_after_settlement(self):
        async def reply():
            await asyncio.sleep(0)
            return stream()

        self.response.read.side_effect = reply
        responses = await asyncio.gather(*(self.controller.respond(self.request()) for _ in range(2)))
        self.assertEqual([r.status for r in responses], [200, 200])
        self.assertEqual(self.budget.summary()["spendUpperUsd"], 0.000399)
        self.assertEqual(self.post.call_count, 2)
        self.assertEqual(self.client.call_count, 1)
        self.assertFalse(self.post.call_args.kwargs["allow_redirects"])
        log = (self.out / "usage.jsonl").read_text()
        self.assertNotIn(self.controller.key, log)
        self.assertNotIn(self.controller.token, log)
        self.assertIn("chatcmpl-1", log)

    async def test_provider_rejection_blocks_later_calls_and_keeps_reserve(self):
        self.response.status = 429
        for _ in range(2):
            with self.assertRaises(web.HTTPPaymentRequired):
                await self.controller.respond(self.request())
        self.assertEqual(self.post.call_count, 1)
        self.assertEqual(self.budget.summary()["reservedUsd"], 0.3244032)
        self.assertIsNone(self.budget.summary()["spendUpperUsd"])
        self.assertEqual(self.budget.summary()["settledCalls"], 0)
        self.assertEqual(self.budget.summary()["committedUpperUsd"], 0.3244032)

    async def test_provider_specific_paid_tools_are_refused(self):
        request = self.request()
        request.json.return_value["tools"] = [{"type": "web_search"}]
        with self.assertRaises(web.HTTPPaymentRequired):
            await self.controller.respond(request)
        self.client.assert_not_called()

    async def test_lost_usage_stops_before_a_queued_call_can_run(self):
        async def truncated():
            await asyncio.sleep(0)
            return stream().split(b"[DONE]")[0]

        self.response.read.side_effect = truncated
        outcomes = await asyncio.gather(
            *(self.controller.respond(self.request()) for _ in range(2)), return_exceptions=True
        )
        for outcome in outcomes:
            self.assertIsInstance(outcome, web.HTTPPaymentRequired)
        self.assertEqual(self.post.call_count, 1)
        self.assertEqual(self.controller.error, "unsettled")
        self.assertEqual(self.budget.summary()["reservedUsd"], 0.3244032)
        self.assertIsNone(self.budget.summary()["spendUpperUsd"])
        self.assertEqual(self.budget.summary()["settledCalls"], 0)
        self.assertEqual(self.budget.summary()["committedUpperUsd"], 0.3244032)
class RecordTest(unittest.TestCase):
    def setUp(self):
        self.review = dict(id="A", owner="w", reviewer="v", assignment=3, submission="s", accepted="s", status="accepted")
        full = dict(preset="danger-full-access", sandbox="danger-full-access", approval="never")
        self.receipt = dict(closed=True, valid=True, reviews=[self.review], members=[
            dict(name="coordinator", role="coordinator", requests=11, valid=True, permissions=dict(id="C", **full)),
            dict(name="w", role="worker", requests=4, valid=True, permissions=dict(id="W", **full)),
            dict(name="v", role="verifier", requests=5, valid=True, confinement="verified",
                 permissions=dict(id="V", preset="custom", sandbox="read-only", approval="never")),
        ])
        self.post = dict(seq=9, agent="coordinator", route={"selectors": [], "targets": []}, text="[done] Findings")
        self.event = dict(type="swarm_finished", actor="coordinator", board_seq=9, data=dict(finished=True, done_seq=9))
        key = dict(task_id="A", assignment_version=3)
        self.snapshot = dict(
            tasks=[dict(id="A", review_policy="independent", state="done", active_submission_id="s",
                        accepted_submission_id="s", assignment_version=3, owner="w", reviewer_id="v")],
            submissions=[dict(id="s", submitted_by="w", **key)],
            verdicts=[dict(submission_id="s", decision="accepted", reviewer_id="v", **key)],
        )

    def test_review_requires_a_worker_and_a_distinct_confined_verifier(self):
        coordinator, owner, verifier = self.receipt["members"]
        worker_review = dict(owner, name="v", permissions=dict(owner["permissions"], id="V"))
        self.assertEqual(verify_records(self.receipt, self.snapshot, [self.post], [self.event]), [])
        for members in (
            None, [owner], [verifier], [owner, worker_review],
            [owner, worker_review, verifier], [owner, verifier, dict(owner, valid=False)],
            [dict(owner, role="coordinator"), verifier], [dict(owner, valid=False), verifier],
            [owner, dict(verifier, valid=1)], [owner, dict(verifier, requests=0)],
            [owner, dict(verifier, confinement="unknown")], [owner, dict(verifier, permissions=None)],
        ):
            with self.subTest(members=members):
                receipt = dict(self.receipt, members=[coordinator, *members] if members else None)
                self.assertIn("review_evidence_mismatch", verify_records(receipt, self.snapshot, [self.post], [self.event]))
        for change in (dict(id="W"), dict(id=None), dict(preset="auto"), dict(preset="danger-full-access"),
                       dict(preset=None), dict(sandbox="workspace-write"), dict(approval="on-request")):
            with self.subTest(change=change):
                altered = dict(verifier, permissions=verifier["permissions"] | change)
                receipt = dict(self.receipt, members=[coordinator, owner, altered])
                self.assertIn("review_evidence_mismatch", verify_records(receipt, self.snapshot, [self.post], [self.event]))

    def test_unassigned_open_and_pending_reviews_are_valid_nonacceptances(self):
        for owner, reviewer, submission, status in (
            (None, None, None, "open"), ("w", None, None, "open"),
            ("w", "v", None, "open"), ("w", "v", "s", "pending"),
        ):
            with self.subTest(owner=owner, reviewer=reviewer, submission=submission):
                review = dict(self.review, owner=owner, reviewer=reviewer, submission=submission, accepted=None, status=status)
                receipt = dict(self.receipt, closed=False, reviews=[review])
                if not submission:
                    receipt["members"] = self.receipt["members"][:2]
                task = dict(self.snapshot["tasks"][0], owner=owner, reviewer_id=reviewer,
                            state="review" if submission else "in_progress",
                            active_submission_id=submission, accepted_submission_id=None)
                snapshot = dict(tasks=[task], submissions=self.snapshot["submissions"] if submission else [], verdicts=[])
                self.assertEqual(verify_records(receipt, snapshot, [], []), [])
                self.assertIs(summarize(receipt, 1)["accepted"], False)

    def test_one_review_needs_a_matching_owner_submission_and_independent_verdict(self):
        def check(snapshot):
            return verify_records(self.receipt, snapshot, [self.post], [self.event])
        self.assertEqual(check(self.snapshot), [])
        for name, change in (("submissions", {"acceptance": "Previous criteria"}),
                             ("tasks", {"acceptance": "Updated criteria"}), ("verdicts", {"assignment_version": 2}), ("verdicts", {"reviewer_id": "w"}),
                             ("tasks", {"active_submission_id": "stale"}), ("submissions", {"submitted_by": "v"})):
            with self.subTest(name=name, change=change):
                altered = self.snapshot | {name: [self.snapshot[name][0] | change]}
                self.assertIn("review_evidence_mismatch", check(altered))
        self.assertIn("review_evidence_mismatch", check(self.snapshot | {"tasks": []}))

    def test_a_receipt_cannot_claim_another_submission_or_a_missing_board_log(self):
        self.review.pop("accepted")
        self.assertIn("review_evidence_mismatch", verify_records(self.receipt, self.snapshot, [self.post], [self.event]))
        self.review["accepted"] = "stale"
        self.assertIn("review_evidence_mismatch", verify_records(self.receipt, self.snapshot, [self.post], [self.event]))
        self.assertIn("closure_evidence_mismatch", verify_records({"reviews": [], "closed": False}, {"tasks": []}, {}, {}))

    def run_summary(self, **records):
        with TemporaryDirectory() as work:
            trial, out = Path(work) / "raw", Path(work) / "summary"
            agent = trial / "agent"
            agent.mkdir(parents=True)
            (trial / "verifier").mkdir()
            result = dict(agent_info=dict(version=HOSTS[0]), verifier_environment_mode="separate",
                          verifier_result=dict(rewards=dict(reward=1)))
            checks = dict(scope=True, product_unchanged=True, failing_requests=True,
                          candidate_selection=True, defect_class=True)
            (trial / "result.json").write_text(json.dumps(records.pop("result", result)))
            (trial / "verifier/checks.json").write_text(json.dumps(records.pop("checks", checks)))
            logs = dict(receipt=self.receipt, tasks=self.snapshot, board=[self.post], events=[self.event])
            for name, value in (logs | records).items():
                (agent / f"{name}.json").write_bytes(value if isinstance(value, bytes) else json.dumps(value).encode())
            args = arguments(["--host", HOSTS[0], "--plugin", "plugin.tgz", "--out", str(out), "--scripted"])
            with patch("run.trial_for", return_value=(trial, "digest")), redirect_stdout(io.StringIO()):
                code = main(args)
            return code, json.loads((out / "summary.json").read_bytes())

    def assert_mismatch(self, error, accepted, closed, **changes):
        code, report = self.run_summary(**changes)
        self.assertEqual(code, 1)
        self.assertFalse(report["environmentComplete"])
        self.assertEqual(report["errors"], [error])
        self.assertEqual(report["reward"], 1)
        self.assertIs(report["closed"], closed)
        self.assertIs(report["accepted"], accepted)
        self.assertEqual(report["independentAccepted"], 1 if accepted else None)

    def test_summary_only_certifies_dimensions_with_valid_evidence(self):
        stale = dict(self.snapshot, verdicts=[dict(self.snapshot["verdicts"][0], assignment_version=2)])
        self.assert_mismatch("review_evidence_mismatch", None, True, tasks=stale)
        self.assert_mismatch("closure_evidence_mismatch", True, None, events=[])
        self.assert_mismatch("invalid_driver_receipt", None, None, receipt=dict(self.receipt, valid=False))

    def test_conflicting_records_for_one_submission_cannot_certify_a_review(self):
        for name, change in (("verdicts", dict(decision="returned")), ("submissions", dict(submitted_by="another"))):
            original = self.snapshot[name][0]
            replay = self.snapshot | {name: [original, original.copy()]}
            code, summary = self.run_summary(tasks=replay)
            self.assertEqual((code, summary["independentAccepted"]), (0, 1))
            for pair in ([original, original | change], [original | change, original]):
                with self.subTest(name=name, records=pair):
                    self.assert_mismatch("review_evidence_mismatch", None, True, tasks=self.snapshot | {name: pair})

    def test_summary_survives_missing_routes_and_malformed_closure_records(self):
        missing_route = self.post.copy()
        missing_route.pop("route")
        for changes in (
            dict(board=[missing_route]), dict(board=[dict(self.post, route=None)]),
            dict(board=[dict(self.post, text=None)]), dict(board=b"[{"),
            dict(board=[dict(self.post, text="\ud800[done]")]),
            dict(events=[None]), dict(events=[dict(self.event, data=None)]),
            dict(receipt=dict(self.receipt, closed="yes")),
        ):
            with self.subTest(changes=changes):
                self.assert_mismatch("closure_evidence_mismatch", True, None, **changes)

    def test_summary_survives_malformed_reviews_and_receipts(self):
        for changes in (
            dict(tasks=None), dict(tasks=dict(self.snapshot, tasks=[dict(id=[])])),
            dict(tasks=dict(self.snapshot, submissions=[{}])), dict(tasks=dict(self.snapshot, verdicts=None)),
            dict(receipt=dict(self.receipt, reviews=[{}])), dict(receipt=dict(self.receipt, reviews=None)),
        ):
            with self.subTest(changes=changes):
                self.assert_mismatch("review_evidence_mismatch", None, True, **changes)
        self.assert_mismatch("invalid_driver_receipt", None, None, receipt=[])

    def test_summary_survives_malformed_grade_without_losing_board_evidence(self):
        result = dict(agent_info=dict(version=HOSTS[0]), verifier_environment_mode="separate",
                      verifier_result=dict(rewards=["bad"]))
        for changes in (dict(checks=None), dict(result=result)):
            with self.subTest(changes=changes):
                code, report = self.run_summary(**changes)
                self.assertEqual(code, 1)
                self.assertEqual(report["errors"], ["invalid_verification"])
                self.assertIsNone(report["reward"])
                self.assertIs(report["accepted"], True)
                self.assertIs(report["closed"], True)

    def test_summary_preserves_verified_negative_results(self):
        self.receipt["closed"] = False
        self.review.update(status="pending", accepted=None)
        self.snapshot["tasks"][0].update(state="review", accepted_submission_id=None)
        self.snapshot["verdicts"] = []
        code, report = self.run_summary(events=[])
        self.assertEqual(code, 1)
        self.assertTrue(report["environmentComplete"])
        self.assertEqual(report["reward"], 1)
        self.assertIs(report["closed"], False)
        self.assertIs(report["accepted"], False)
        self.assertEqual(report["independentAccepted"], 0)

    def test_a_finish_requires_one_linked_post_in_the_current_round(self):
        first = dict(self.event, board_seq=2, data=dict(finished=True, done_seq=2))
        reopen = dict(type="swarm_reopened", actor="coordinator", board_seq=3, data=dict(finished=False))
        posts = [dict(self.post, seq=2), self.post]
        events = [first, reopen, self.event]
        self.assertEqual(verify_records(self.receipt, self.snapshot, posts, events), [])
        for board, finish in (
            (posts, dict(self.event, data=first["data"])),
            (posts, dict(self.event, board_seq=8)),
            (posts + [dict(self.post, agent="w")], self.event),
        ):
            with self.subTest(board=board, finish=finish):
                errors = verify_records(self.receipt, self.snapshot, board, [first, reopen, finish])
                self.assertIn("closure_evidence_mismatch", errors)

    def test_done_uses_the_hosts_javascript_whitespace_rules(self):
        for prefix, valid in ((" \t", True), ("\ufeff", True), ("\u0085", False)):
            with self.subTest(prefix=prefix):
                post = dict(self.post, text=prefix + "[done] Findings")
                errors = verify_records(self.receipt, self.snapshot, [post], [self.event])
                self.assertEqual(errors, [] if valid else ["closure_evidence_mismatch"])

    def test_only_an_unaddressed_completion_certifies_closure(self):
        targeted = {"selectors": [], "targets": [{"member": "w"}]}
        for update in ({"route": targeted}, {"text": "[done] @w recheck"}, {"text": "[done] @#ops"}):
            with self.subTest(update=update):
                errors = verify_records(self.receipt, self.snapshot, [self.post | update], [self.event])
                self.assertIn("closure_evidence_mismatch", errors)
        literals = self.post | {"text": "[done] Updated `@w` and dev@example.test"}
        self.assertEqual(verify_records(self.receipt, self.snapshot, [literals], [self.event]), [])

    def test_neither_a_directed_done_nor_an_event_without_a_post_certifies_closure(self):
        for posts, events in (([], [self.event]), ([self.post], []), ([self.post], [self.event, self.event]),
                              ([self.post | {"agent": "w"}], [self.event]),
                              ([self.post | {"route": {"selectors": ["@w"]}}], [self.event])):
            self.assertIn("closure_evidence_mismatch", verify_records(self.receipt, self.snapshot, posts, events))
        self.assertEqual(verify_records(self.receipt | {"closed": False}, self.snapshot, [self.post], []), [])
