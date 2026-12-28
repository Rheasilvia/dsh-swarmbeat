import asyncio
import json
import sys
import unittest
from copy import copy
from unittest.mock import patch

import run
import scripted


class MonitorRecovery(scripted.Script):
    alerted = False
    reading = False
    waited = False

    def coordinator(self):
        yield
        yield "swarm_thread", {"action": "create", "id": "audit", "title": "Audit"}
        yield scripted.task("create", title="Quota audit", review_policy="ordinary", acceptance="Correct verdict.json")
        for name, role, brief in (("author", "worker", "Write verdict.json."), ("watch", "monitor", "Watch for stalls.")):
            yield "swarm", dict(action="add", name=name, role=role, workspace="inherit", brief=brief)
        yield "swarm", dict(action="monitor", mode="active")
        self.assigned.set()
        yield None
        yield "read_board", {"since": 0}
        yield "post_message", {"to": [], "text": "[done] Reviewed the audit."}

    def worker(self):
        yield
        yield self.assigned
        yield "write", {"file_path": "/app/verdict.json", "content": self.answer}
        proof = yield "post_message", {"to": [], "task_id": "quota", "text": "Quota delivery posted."}
        self.delivery = scripted.last_result(proof)["seq"]

    async def next_step(self, request, tools):
        user = [str(m["content"]) for m in request["messages"] if m["role"] == "user"]
        if not self.waited and any("@watch Watch for stalls." in text for text in user):
            if not self.reading:
                self.reading = True
                return "read_board", {"since": 0}
            self.waited = True
            return "swarm_wait", {"since": scripted.last_result(request)["head"], "mentions_only": False}
        if not self.alerted and any("[monitor] tick:" in text for text in user):
            self.alerted = True
            return "post_message", dict(to=["@coordinator"], kind="stall",
                                        text=f"[stall] Unassigned quota after #{self.delivery}.")
        return await super().next_step(request, tools)


class SubmitBeforeWriting(scripted.Script):
    def __init__(self, answer):
        self.allowed = asyncio.Event()
        self.written = asyncio.Event()
        super().__init__(answer)

    def worker(self):
        yield
        yield self.assigned
        proof = yield "post_message", {"to": [], "task_id": "quota", "text": "Ready for inspection."}
        yield scripted.task("submit", evidence=[{"seq": scripted.last_result(proof)["seq"]}])
        self.submitted.set()
        yield self.allowed
        yield "write", {"file_path": "/app/verdict.json", "content": self.answer}
        self.written.set()

    async def next_step(self, request, tools):
        step = await super().next_step(request, tools)
        if step and step[0] == "post_message" and step[1]["to"] == ["@coordinator"]:
            self.allowed.set()
            await asyncio.wait_for(self.written.wait(), 10)
        return step


class LeadingBom(scripted.Script):
    async def next_step(self, request, tools):
        step = await super().next_step(request, tools)
        if step and step[0] == "post_message" and step[1]["text"].startswith("[done]"):
            step[1]["text"] = "\ufeff" + step[1]["text"]
        return step


class ContainerCases(unittest.TestCase):
    def exercise(self, scenario, expected_exit=0):
        args = copy(options)
        args.out /= scenario.__name__
        with patch.object(scripted, "Script", scenario):
            code = run.main(args)
        result = run.read(args.out / "summary.json")
        self.assertEqual(code, expected_exit, result)
        self.assertEqual(result["mode"], "scripted")
        self.assertFalse(result["liveTaskPassed"])
        return result, args.out / result["trial"] / "agent"

    def test_current_read_and_independent_verdict(self):
        for scenario in (scripted.Script, LeadingBom):
            with self.subTest(scenario=scenario.__name__):
                summary, agent = self.exercise(scenario)
                self.assertEqual(summary["errors"], [])
                self.assertEqual(summary["reward"], 1)
                self.assertEqual((summary["independentRequired"], summary["independentAccepted"]), (1, 1))
                self.assertIs(summary["accepted"], True)
                self.assertIs(summary["closed"], True)
                prefix = "\ufeff[done]" if scenario is LeadingBom else "[done]"
                self.assertTrue(run.read(agent / "board.json")[-1]["text"].startswith(prefix))

    def test_read_failure_stops_before_verdict(self):
        summary, _ = self.exercise(SubmitBeforeWriting, expected_exit=1)
        self.assertIn("verifier_read_failed", summary["errors"])
        self.assertFalse(summary["environmentComplete"])
        self.assertIsNone(summary["accepted"])
        self.assertIsNone(summary["closed"])

    def test_monitor_gets_one_host_tick_before_closure(self):
        summary, agent = self.exercise(MonitorRecovery, expected_exit=1)
        self.assertEqual(summary["errors"], [])
        self.assertTrue(summary["environmentComplete"])
        self.assertEqual(summary["independentRequired"], 0)
        self.assertIsNone(summary["accepted"])
        self.assertEqual(summary["reward"], 1)
        self.assertIs(summary["closed"], True)
        sessions = run.read(agent / "session-events.json")
        ticks = [s["id"] for s in sessions for e in s["events"] if e["type"] == "user/message"
                 and e["data"]["source"].get("reason") == "monitor_tick"]
        members = run.read(agent / "receipt.json")["members"]
        watch = next(m["permissions"]["id"] for m in members if m["role"] == "monitor")
        self.assertEqual(ticks, [watch])
        events = next(s["events"] for s in sessions if s["id"] == watch)
        waits = [e["data"]["callId"] for e in events
                 if e["type"] == "tool/call" and e["data"]["name"] == "swarm_wait"]
        self.assertEqual(len(waits), 1)
        result = next(e["data"]["message"] for e in events
                      if e["type"] == "tool/result" and e["data"]["message"]["toolCallId"] == waits[0])
        parked = json.loads(result["content"][0]["text"])
        self.assertIs(parked["parked"], True)
        self.assertIs(parked["mentionsOnly"], True)
        self.assertEqual([e["data"]["source"]["reason"] for e in events if e["type"] == "user/message"
                          and e["data"]["source"].get("kind") == "agy-swarm/board-wake"], ["monitor_tick"])
        posts = run.read(agent / "board.json")
        self.assertEqual([p["agent"] for p in posts[-3:]], ["author", "watch", "coordinator"])
        self.assertEqual(posts[-2]["kind"], "stall")
        self.assertEqual(posts[-2]["route"]["selectors"], ["@coordinator"])


if __name__ == "__main__":
    options = run.arguments([*sys.argv[1:], "--scripted"])
    unittest.main(argv=[sys.argv[0]], verbosity=2)
