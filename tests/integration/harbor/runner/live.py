import asyncio
import json

import httpx
from starlette.exceptions import HTTPException

from .billing import NANO, Ledger
from .schema import Budget, Pricing, Sampling


def validate_route(plan):
    try:
        snapshot = dict(plan["pricing"])
        name = snapshot.pop("id")
        prices = Pricing.model_validate(snapshot)
        sampling = Sampling.model_validate(plan["sampling"])
        Budget.model_validate(plan["budget"])
        if (
            plan["endpoint"] != "https://api.deepseek.com"
            or prices.model != plan["model"]
            or type(plan["thinking"]) is not bool
            or sampling.max_tokens > prices.context_tokens
            or not plan["digests"].get(f"variants/pricing/{name}.yaml")
        ):
            raise ValueError
    except (ValueError, KeyError, TypeError):
        raise ValueError("Unbounded or unpinned DeepSeek route") from None


async def completion_from_stream(response, model):
    message = {"role": "assistant", "content": ""}
    calls = {}
    usage = finish = identity = created = None
    async for line in response.aiter_lines():
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            break
        chunk = json.loads(data)
        identity = chunk.get("id", identity)
        created = chunk.get("created", created)
        if chunk.get("usage"):
            usage = chunk["usage"]
        for choice in chunk["choices"]:
            if choice["index"] != 0:
                raise ValueError("Unexpected choice")
            finish = choice.get("finish_reason") or finish
            delta = choice.get("delta") or {}
            for name in ("content", "reasoning_content"):
                if delta.get(name):
                    message[name] = message.get(name, "") + delta[name]
            for piece in delta.get("tool_calls") or []:
                tool = calls.setdefault(
                    piece["index"],
                    {
                        "type": "function",
                        "id": "",
                        "function": {"name": "", "arguments": ""},
                    },
                )
                if piece.get("id"):
                    tool["id"] = piece["id"]
                for key in ("name", "arguments"):
                    tool["function"][key] += piece.get("function", {}).get(key) or ""
    else:
        raise ValueError("Truncated completion")
    if not identity or not finish or not usage:
        raise ValueError("Incomplete completion")
    if calls:
        message["tool_calls"] = [calls[i] for i in range(len(calls))]
    return {
        "id": identity,
        "created": created,
        "model": model,
        "object": "chat.completion",
        "choices": [{"index": 0, "finish_reason": finish, "message": message}],
        "usage": usage,
    }


class DeepSeekProvider:
    url = ""

    def __init__(self, plan, row, ledger, credential, *, max_usd=None, transport=None):
        validate_route(plan)
        self.plan = plan
        self.ledger = Ledger(ledger, plan, row, max_usd)
        self.credential = credential
        self.transport = transport
        self.requests = []
        self.usage = []
        self.errors = []
        self.aborted = asyncio.Event()
        self.exit = None
        self.trial_name = None

    @property
    def spend_usd(self):
        if None in self.usage:
            return None
        return sum(usage["nano_usd"] for usage in self.usage) / NANO

    @property
    def reserved_usd(self):
        return self.usage.count(None) * self.ledger.reserve_nano / NANO

    async def control(self, driver):
        task = asyncio.create_task(driver)
        cutoff = asyncio.create_task(self.aborted.wait())
        try:
            done, _ = await asyncio.wait(
                {task, cutoff},
                return_when=asyncio.FIRST_COMPLETED,
                timeout=self.plan["timeouts"]["trial_seconds"],
            )
            if task in done:
                return task.result()
            if not done:
                self.exit = "timeout"
                self.errors.append("Trial deadline expired")
                self.aborted.set()
        finally:
            task.cancel()
            cutoff.cancel()
            await asyncio.gather(task, cutoff, return_exceptions=True)

    async def completion(self, request):
        if self.aborted.is_set():
            raise HTTPException(402, "Trial stopped")
        if request["model"] != self.plan["model"]:
            raise HTTPException(400, "Unexpected model")
        payload = {
            k: request[k]
            for k in ("model", "messages", "tools", "tool_choice")
            if k in request
        }
        payload.update(
            **self.plan["sampling"],
            stream=True,
            stream_options={"include_usage": True},
            thinking={"type": "enabled" if self.plan["thinking"] else "disabled"},
        )
        call = self.ledger.reserve()
        if call is None:
            self.exit = "budget_aborted"
            self.errors.append("Insufficient budget")
            self.aborted.set()
            raise HTTPException(402, "Insufficient budget")
        index = len(self.requests)
        self.requests.append(payload)
        self.usage.append(None)
        try:
            async with httpx.AsyncClient(
                transport=self.transport, trust_env=False, timeout=60
            ) as client:
                async with client.stream(
                    "POST",
                    self.plan["endpoint"] + "/chat/completions",
                    headers={"Authorization": "Bearer " + self.credential},
                    json=payload,
                ) as response:
                    response.raise_for_status()
                    result = await completion_from_stream(response, payload["model"])
            if self.credential in json.dumps(result):
                raise ValueError("Unexpected response")
            self.usage[index] = self.ledger.reconcile(call, result["usage"])
            return result
        except Exception:
            self.exit = "provider_error"
            self.errors.append("Incomplete DeepSeek response")
            self.aborted.set()
            raise HTTPException(402, "Trial stopped") from None
