import asyncio
import json
from datetime import UTC, datetime
from secrets import compare_digest, token_urlsafe

from aiohttp import ClientSession, ClientTimeout, web


MODEL = "deepseek-flash"
CONTEXT = 1_048_576
OUTPUT = 8192
NANO = 1_000_000_000
HIT, MISS, COMPLETION = 6, 300, 1200
RESERVE = CONTEXT * max(HIT, MISS) + OUTPUT * COMPLETION


class Stopped(RuntimeError):
    pass


class Budget:
    def __init__(self, cap, out):
        self.limit = int(cap * NANO)
        self.out = out
        self.spent = 0
        self.pending = set()
        self.unpriced = False
        self.calls = 0

    def record(self, **row):
        with (self.out / "usage.jsonl").open("a") as log:
            print(json.dumps(dict(utc=datetime.now(UTC).isoformat(), **row)), file=log)

    def reserve(self, role="unknown"):
        if self.spent + (len(self.pending) + 1) * RESERVE > self.limit:
            raise Stopped("budget_exhausted")
        self.calls += 1
        self.pending.add(self.calls)
        self.record(call=self.calls, role=role, requestedModel=MODEL, reservedNanoUsd=RESERVE)
        return self.calls

    def settle(self, request, data):
        events = [line[5:].strip() for line in data.splitlines() if line.startswith(b"data:")]
        if not events or request not in self.pending:
            raise Stopped("unsettled")
        complete = events[-1] == b"[DONE]"
        chunks = []
        for event in events[:-1] if complete else events:
            try:
                chunk = json.loads(event)
            except ValueError:
                raise Stopped("unsettled") from None
            if chunk.get("model") != MODEL:
                self.unpriced = True
                raise Stopped("unexpected_response_model")
            chunks.append(chunk)
        if not complete:
            raise Stopped("unsettled")
        reports = [chunk["usage"] for chunk in chunks if chunk.get("usage")]
        reasons = [choice["finish_reason"] for chunk in chunks for choice in chunk["choices"]
                   if choice.get("finish_reason") is not None]
        if len(reports) != 1 or len(reasons) != 1 or not reasons[0]:
            raise Stopped("unsettled")
        fields = ("prompt_cache_hit_tokens", "prompt_cache_miss_tokens", "completion_tokens",
                  "prompt_tokens", "total_tokens")
        usage = {key: reports[0].get(key) for key in fields}
        hit, miss, output, prompt, total = usage.values()
        if (not all(type(n) is int and n >= 0 for n in usage.values())
                or hit + miss != prompt or total != prompt + output
                or prompt > CONTEXT or output > OUTPUT):
            raise Stopped("unsettled")
        charge = hit * HIT + miss * MISS + output * COMPLETION
        tool_indexes = {
            tool["index"] for chunk in chunks for choice in chunk["choices"]
            for tool in (choice.get("delta") or {}).get("tool_calls") or []
        }
        self.record(call=request, peakNanoUsd=charge, responseId=chunks[0]["id"],
                    model=chunks[0]["model"], toolCount=len(tool_indexes), **usage)
        self.pending.remove(request)
        self.spent += charge
        if reasons[0] not in ("stop", "tool_calls"):
            raise Stopped("provider_interrupted")

    def summary(self):
        return {
            "capUsd": self.limit / NANO,
            "spendUpperUsd": None if self.pending else self.spent / NANO,
            "reservedUsd": len(self.pending) * RESERVE / NANO,
            "priceSnapshot": "deepseek-flash-peak-2026-12-28",
            "providerCalls": self.calls,
            "settledCalls": self.calls - len(self.pending),
            "committedUpperUsd": None if self.unpriced else (self.spent + len(self.pending) * RESERVE) / NANO,
        }


class Controller:
    def __init__(self, key, budget, script):
        self.serial = asyncio.Lock()
        self.client = None
        self.key = key
        self.budget = budget
        self.script = script
        self.token = token_urlsafe(32)
        self.stopped = asyncio.Event()
        self.error = None
        self.calls = 0

    async def close(self):
        if self.client is not None:
            await self.client.close()

    async def live(self, request):
        if not self.key or not self.budget or self.stopped.is_set():
            raise Stopped("stopped")
        tools = request.get("tools", [])
        choice = request.get("tool_choice")
        if any(t["type"] != "function" for t in tools) or (
            isinstance(choice, dict) and choice.get("type") != "function"
        ):
            raise Stopped("unsupported_provider_tool")
        actions = next((t["function"]["parameters"]["properties"]["action"]["enum"]
                        for t in tools if t["function"]["name"] == "swarm_task"), [])
        roles = {"assign": "coordinator", "submit": "worker", "verdict": "verifier"}
        role = next((role for action, role in roles.items() if action in actions), "other")
        call = self.budget.reserve(role)
        payload = {k: request[k] for k in ("messages", "tools", "tool_choice") if k in request}
        payload.update(model=MODEL, max_tokens=OUTPUT, stream=True,
                       stream_options={"include_usage": True}, thinking={"type": "disabled"})
        if self.client is None:
            self.client = ClientSession(timeout=ClientTimeout(total=60), trust_env=False)
        async with self.client.post(
            "https://api.deepseek.com/chat/completions", json=payload,
            headers={"Authorization": "Bearer " + self.key}, allow_redirects=False,
        ) as response:
            if response.status != 200:
                raise Stopped("provider_error")
            data = await response.read()
        if self.key.encode() in data:
            raise Stopped("provider_error")
        self.budget.settle(call, data)
        return data

    async def respond(self, request):
        if not compare_digest(request.headers.get("Authorization", ""), "Bearer " + self.token):
            raise web.HTTPUnauthorized()
        if self.stopped.is_set():
            raise web.HTTPPaymentRequired()
        try:
            body = await request.json()
            if body["model"] != MODEL or not body.get("stream") or self.calls >= 180:
                raise Stopped("unexpected_request")
            self.calls += 1
            if self.script is not None:
                data = await self.script.reply(body)
            else:
                async with self.serial:
                    data = await self.live(body)
            return web.Response(body=data, content_type="text/event-stream")
        except Exception as exc:
            self.error = self.error or (str(exc) if isinstance(exc, Stopped) else type(exc).__name__)
            self.stopped.set()
            raise web.HTTPPaymentRequired() from None
