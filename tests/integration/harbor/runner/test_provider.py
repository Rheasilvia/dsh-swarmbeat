import asyncio
import json
import unittest
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from model import MODEL, Budget, Controller


def stream(reason, *, report_usage=True, response_id="first", wrong_model_at=()):
    item = dict(id=response_id, model=MODEL, object="chat.completion.chunk", created=1793084907)
    delta = {"role": "assistant", "content": "ok"}
    if reason == "tool_calls":
        delta = {"role": "assistant", "tool_calls": [
            dict(index=0, id="call-1", type="function", function=dict(name="read", arguments="{}"))
        ]}
    chunks = [
        dict(item, choices=[dict(index=0, delta=delta, finish_reason=None)], usage=None),
        dict(item, choices=[dict(index=0, delta={}, finish_reason=reason)], usage=None),
    ]
    if report_usage:
        usage = dict(prompt_tokens=160000, prompt_cache_hit_tokens=0, prompt_cache_miss_tokens=160000,
                     completion_tokens=1, total_tokens=160001)
        chunks.append(dict(item, choices=[], usage=usage))
    for index in wrong_model_at:
        chunks[index]["model"] = "deepseek-v4-pro"
    return ("".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n").encode()


class ProviderTest(unittest.IsolatedAsyncioTestCase):
    async def dispatch_pair(self, first):
        out = Path(self.enterContext(TemporaryDirectory()))
        controller = Controller("synthetic-secret", Budget(Decimal("0.50"), out), None)
        headers = {"Authorization": "Bearer " + controller.token}
        body = dict(model=MODEL, stream=True, messages=[dict(role="user", content="hello")])
        queued = asyncio.Event()

        async def second_body():
            queued.set()
            return body

        replies = iter((first, stream("stop", response_id="second")))

        async def read():
            await queued.wait()
            return next(replies)

        with patch("model.ClientSession") as client:
            post = client.return_value.post
            response = post.return_value.__aenter__.return_value
            response.status = 200
            response.read = AsyncMock(side_effect=read)
            results = await asyncio.gather(
                controller.respond(SimpleNamespace(headers=headers, json=AsyncMock(return_value=body))),
                controller.respond(SimpleNamespace(headers=headers, json=second_body)),
                return_exceptions=True,
            )
        statuses = [result.status for result in results]
        return statuses, post.call_count, controller

    async def test_normal_completion_allows_queued_request(self):
        for reason in ("stop", "tool_calls"):
            with self.subTest(reason=reason):
                statuses, posts, controller = await self.dispatch_pair(stream(reason))
                self.assertEqual((statuses, posts), ([200, 200], 2))
                self.assertFalse(controller.stopped.is_set())
                summary = controller.budget.summary()
                self.assertEqual(summary["settledCalls"], 2)
                self.assertEqual(summary["committedUpperUsd"], 0.0960024)

    async def test_interruption_settles_once_and_stops_queued_request(self):
        for reason in ("insufficient_system_resource", "aborted", "error"):
            with self.subTest(reason=reason):
                statuses, posts, controller = await self.dispatch_pair(stream(reason))
                self.assertEqual((statuses, posts), ([402, 402], 1))
                self.assertTrue(controller.stopped.is_set())
                summary = controller.budget.summary()
                self.assertEqual(summary["settledCalls"], 1)
                self.assertEqual(summary["reservedUsd"], 0)
                self.assertEqual(summary["spendUpperUsd"], 0.0480012)

    async def test_interruption_without_usage_keeps_reservation(self):
        statuses, posts, controller = await self.dispatch_pair(stream("aborted", report_usage=False))
        self.assertEqual((statuses, posts), ([402, 402], 1))
        self.assertTrue(controller.stopped.is_set())
        summary = controller.budget.summary()
        self.assertEqual(summary["settledCalls"], 0)
        self.assertEqual(summary["reservedUsd"], 0.3244032)
        self.assertIsNone(summary["spendUpperUsd"])
        self.assertEqual(summary["committedUpperUsd"], 0.3244032)

    async def test_wrong_model_anywhere_blocks_dispatch_and_invalidates_price_bound(self):
        for indexes in ((0, 1, 2), (0,), (1,), (2,)):
            with self.subTest(indexes=indexes):
                statuses, posts, controller = await self.dispatch_pair(stream("stop", wrong_model_at=indexes))
                self.assertEqual((statuses, posts), ([402, 402], 1))
                self.assertTrue(controller.stopped.is_set())
                summary = controller.budget.summary()
                self.assertEqual(summary["settledCalls"], 0)
                self.assertEqual(summary["reservedUsd"], 0.3244032)
                self.assertIsNone(summary["spendUpperUsd"])
                self.assertIsNone(summary["committedUpperUsd"])

    async def test_truncated_wrong_model_stream_has_no_price_bound(self):
        first = stream("stop", wrong_model_at=(0,)).split(b"data: [DONE]")[0]
        statuses, posts, controller = await self.dispatch_pair(first)
        self.assertEqual((statuses, posts), ([402, 402], 1))
        self.assertIsNone(controller.budget.summary()["committedUpperUsd"])
