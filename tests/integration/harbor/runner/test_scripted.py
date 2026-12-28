import json
import unittest

from model import Stopped
from scripted import Script


TOOLS = [
    {"type": "function", "function": {"name": "swarm_task", "parameters": {
        "properties": {"action": {"enum": ["get", "verdict"]}},
    }}},
    {"type": "function", "function": {"name": "read", "parameters": {}}},
]
READ = ("<path>/app/verdict.json</path>\n<type>file</type>\n<content>\n"
        '1: {"wrong": true}\n\n(End of file - total 1 lines)\n</content>')


def tool_call(reply):
    delta = json.loads(reply.splitlines()[0][6:])["choices"][0]["delta"]
    return delta["tool_calls"][0]


class ScriptedVerifierTest(unittest.IsolatedAsyncioTestCase):
    async def read_request(self):
        script = Script("{}")
        script.submitted.set()
        messages = []
        request = {"tools": TOOLS, "messages": messages}
        get = tool_call(await script.reply(request))
        task = {"active_submission_id": "s", "assignment_version": 3, "revision": 5}
        messages.append({"role": "tool", "tool_call_id": get["id"], "content": json.dumps({"task": task})})
        read = tool_call(await script.reply(request))
        self.assertEqual(read["function"]["name"], "read")
        return script, request, read["id"]

    async def test_no_verdict_without_a_readable_file(self):
        for result in (
            'Error: cannot read "/app/verdict.json": not found',
            "Error: permission denied reading /app/verdict.json",
            None, "", {}, "unreadable", READ.replace("verdict.json", "other.json"),
            READ.split("1:")[0] + "</content>",
        ):
            with self.subTest(result=result):
                script, request, call_id = await self.read_request()
                if result is not None:
                    request["messages"].append({"role": "tool", "tool_call_id": call_id, "content": result})
                with self.assertRaisesRegex(Stopped, "^verifier_read_failed$"):
                    await script.reply(request)

    async def test_readable_answer_leaves_correctness_to_the_scorer(self):
        script, request, call_id = await self.read_request()
        request["messages"].append({"role": "tool", "tool_call_id": call_id, "content": READ})
        verdict = tool_call(await script.reply(request))["function"]
        self.assertEqual(verdict["name"], "swarm_task")
        args = json.loads(verdict["arguments"])
        self.assertEqual((args["action"], args["decision"], args["submission_id"]), ("verdict", "accepted", "s"))

    async def test_an_unrelated_read_result_cannot_authorize_this_submission(self):
        script, request, _ = await self.read_request()
        request["messages"].append({"role": "tool", "tool_call_id": "another-call", "content": READ})
        with self.assertRaisesRegex(Stopped, "^verifier_read_failed$"):
            await script.reply(request)
