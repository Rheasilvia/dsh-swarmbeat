import json
import secrets
import time
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread


def user_messages(messages):
    return [
        m["content"] if isinstance(m["content"], str) else
        "".join(part["text"] for part in m["content"] if part["type"] == "text")
        for m in messages if m["role"] == "user"
    ]


class ScriptedProvider:
    def __init__(self, script: Path, goal: str):
        self.script = json.loads(script.read_text())
        self.goal = goal
        self.history = {}
        self.counts = Counter()
        self.requests = []
        self.errors = []

    def reply(self, request: dict) -> dict:
        self.requests.append(request)
        tools = {item["function"]["name"] for item in request.get("tools", [])}
        if not tools.intersection(("swarm", "read_board")):
            self.counts["other"] += 1
            return {"role": "assistant", "content": "Review"}
        users = user_messages(request["messages"])
        actor = next((
            name for name in self.script if name != "root" and
            any(f"@{name} " in message for message in users)
        ), "root")
        index = self.counts[actor]
        self.counts[actor] += 1
        if actor == "root" and index == 0:
            goal = self.goal if self.history.get("phase") == "post" else "/beat " + self.goal
            if users.count(goal) != 1 or "swarm" not in tools:
                self.errors.append("Missing /beat delivery or initial tools")
        step = self.script[actor][index]
        if "text" in step:
            return {"role": "assistant", "content": step["text"]}
        tool = step["tool"]
        if tool not in tools:
            raise ValueError("Unavailable scripted tool")
        args = {k: self.goal if v == "{goal}" else v for k, v in step["args"].items()}
        call = {
            "type": "function", "id": "call_" + secrets.token_hex(6),
            "function": {"name": tool, "arguments": json.dumps(args)},
        }
        return {"role": "assistant", "content": None, "tool_calls": [call]}

    def __enter__(self):
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                return

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["content-length"])))
                try:
                    message = provider.reply(body)
                except (IndexError, KeyError, ValueError):
                    provider.errors.append("Script and requests diverged")
                    message = {"role": "assistant", "content": "Stop."}
                result = {
                    "id": "chatcmpl-" + secrets.token_hex(8),
                    "object": "chat.completion", "created": int(time.time()),
                    "model": body["model"],
                    "choices": [{
                        "index": 0, "message": message,
                        "finish_reason": "tool_calls" if "tool_calls" in message else "stop",
                    }],
                    "usage": {"prompt_tokens": 6, "completion_tokens": 3, "total_tokens": 9},
                }
                buffer = json.dumps(result).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(buffer)))
                self.end_headers()
                self.wfile.write(buffer)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_port}/v1"
        Thread(target=self.server.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *args):
        self.server.shutdown()
        self.server.server_close()
