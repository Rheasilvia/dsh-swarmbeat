import asyncio
import json
from uuid import uuid4

from model import MODEL, Stopped


def task(action, **args):
    return "swarm_task", {"action": action, "task_id": "quota", **args}


def last_result(request):
    message = next(m for m in reversed(request["messages"]) if m["role"] == "tool")
    return json.loads(message["content"])


class Script:
    def __init__(self, answer):
        self.answer = answer
        self.verdict_read = "call_" + uuid4().hex
        self.assigned = asyncio.Event()
        self.submitted = asyncio.Event()
        self.roles = {
            "assign": self.coordinator(),
            "submit": self.worker(),
            "verdict": self.verifier(),
        }
        for role in self.roles.values():
            next(role)

    def coordinator(self):
        yield
        yield "swarm_thread", {"action": "create", "id": "audit", "title": "Audit"}
        yield task("create", title="Quota audit", review_policy="independent", acceptance="Correct verdict.json")
        for name, role in (("reviewer", "verifier"), ("author", "worker")):
            yield "swarm", {"action": "add", "name": name, "role": role, "workspace": "inherit",
                            "brief": "Check verdict.json." if role == "verifier" else "Write verdict.json."}
        yield task("assign_reviewer", reviewer_id="reviewer")
        yield task("assign", owner="author")
        self.assigned.set()
        yield None
        yield "read_board", {"since": 0}
        yield "post_message", {"to": [], "text": "[done] Quota audit reviewed."}

    def worker(self):
        yield
        yield self.assigned
        yield "write", {"file_path": "/app/verdict.json", "content": self.answer}
        proof = yield "post_message", {"to": [], "task_id": "quota", "text": "Wrote verdict.json."}
        yield task("submit", evidence=[{"seq": last_result(proof)["seq"]}])
        self.submitted.set()

    def verifier(self):
        yield
        yield self.submitted
        request = yield task("get")
        current = last_result(request)["task"]
        request = yield "read", {"file_path": "/app/verdict.json"}
        messages = request.get("messages") or []
        result = next((m for m in reversed(messages) if m.get("role") == "tool"), {})
        content = result.get("content")
        header = "<path>/app/verdict.json</path>\n<type>file</type>\n<content>\n1: "
        if (result.get("tool_call_id") != self.verdict_read or result.get("isError") or not isinstance(content, str)
                or not content.startswith(header) or not content.rstrip().endswith("</content>")):
            raise Stopped("verifier_read_failed")
        yield task("verdict", decision="accepted", submission_id=current["active_submission_id"],
                   assignment_version=current["assignment_version"], expected_revision=current["revision"],
                   reason="Checked verdict.json.")
        yield "post_message", {"to": ["@coordinator"], "text": "Review recorded.", "task_id": "quota"}

    async def next_step(self, request, tools):
        actions = tools.get("swarm_task", {}).get("parameters", {}).get("properties", {}).get("action", {}).get("enum", [])
        role = next((role for name, role in self.roles.items() if name in actions), None)
        step = None
        if role:
            try:
                step = role.send(request)
                if isinstance(step, asyncio.Event):
                    await asyncio.wait_for(step.wait(), 15)
                    step = role.send(request)
            except StopIteration:
                pass
        return step

    async def reply(self, request):
        tools = {tool["function"]["name"]: tool["function"] for tool in request.get("tools", [])}
        step = await self.next_step(request, tools)
        delta = {"role": "assistant", "content": "Complete."}
        if step:
            name, args = step
            if name not in tools:
                raise Stopped("missing_tool_" + name)
            delta = {"role": "assistant", "tool_calls": [{
                "type": "function", "index": 0, "id": self.verdict_read if name == "read" else "call_" + uuid4().hex,
                "function": {"name": name, "arguments": json.dumps(args)},
            }]}
        item = {"id": "chatcmpl-" + uuid4().hex, "object": "chat.completion.chunk", "model": MODEL}
        chunks = []
        for piece, reason in ((delta, None), ({}, "tool_calls" if step else "stop")):
            chunk = dict(item, choices=[{"index": 0, "delta": piece, "finish_reason": reason}])
            chunks.append("data: " + json.dumps(chunk) + "\n\n")
        return ("".join(chunks) + "data: [DONE]\n\n").encode()
