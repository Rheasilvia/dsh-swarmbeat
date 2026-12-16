import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

import httpx
import pytest

from runner.plan import freeze_plan

ROOT = Path(__file__).resolve().parents[1]
SMOKE = ROOT / "experiments/delegation.yaml"


@pytest.mark.parametrize("value", [None, "", "  "])
def test_live_cli_requires_controller_credentials_before_staging(tmp_path, value):
    env = os.environ.copy()
    env.pop("DEEPSEEK_API_KEY", None)
    if value is not None:
        env["DEEPSEEK_API_KEY"] = value
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "runner",
            "trial",
            SMOKE,
            "--archive",
            tmp_path / "missing",
            "--output",
            tmp_path / "attempt",
            "--ledger",
            tmp_path / "ledger",
            "--live",
        ],
        env=env,
        text=True,
        capture_output=True,
        cwd=ROOT,
    )
    assert result.returncode == 2
    assert "Missing DeepSeek controller credential" in result.stderr
    assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("field", ["pricing", "max_tokens", "endpoint"])
def test_paid_route_must_be_bounded_before_opening_an_archive(
    tmp_path, field, monkeypatch
):
    from runner.trial import run_trial

    plan = freeze_plan(SMOKE)
    if field == "max_tokens":
        del plan["sampling"]["max_tokens"]
    elif field == "pricing":
        del plan["pricing"]["id"]
    else:
        plan["endpoint"] = "https://example.org"
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-only")
    with pytest.raises(ValueError, match="Unbounded or unpinned"):
        run_trial(
            plan,
            0,
            tmp_path / "missing",
            tmp_path / "attempt",
            live=True,
            ledger=tmp_path / "ledger",
        )
    assert not list(tmp_path.iterdir())


USAGE = {
    "prompt_tokens": 100,
    "prompt_cache_hit_tokens": 60,
    "prompt_cache_miss_tokens": 40,
    "completion_tokens": 5,
    "total_tokens": 105,
}
CHAT = {"model": "deepseek-flash", "messages": [{"role": "user", "content": "hello"}]}


def stream(usage=USAGE):
    deltas = [
        {"role": "assistant", "reasoning_content": "first "},
        {
            "reasoning_content": "next",
            "tool_calls": [
                {
                    "index": 0,
                    "id": "call_1",
                    "type": "function",
                    "function": {"name": "read_board", "arguments": "{"},
                }
            ],
        },
        {"tool_calls": [{"index": 0, "function": {"arguments": "}"}}]},
    ]
    chunks = [
        {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
        for delta in deltas
    ]
    chunks += [
        {"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]},
        {"choices": [], "usage": usage},
    ]
    data = "".join(
        "data: " + json.dumps({"id": "fixture", "created": 100, **c}) + "\n\n"
        for c in chunks
    )
    return httpx.Response(
        200,
        text=data + "data: [DONE]\n\n",
        headers={"content-type": "text/event-stream"},
    )


def controller(tmp_path, upstream, **kwargs):
    from runner.live import DeepSeekProvider
    from runner.trial import capture_server

    plan = freeze_plan(SMOKE)
    plan["thinking"] = True
    provider = DeepSeekProvider(
        plan,
        plan["trials"][0],
        tmp_path / "ledger",
        "test-only-credential",
        transport=httpx.MockTransport(upstream),
        **kwargs,
    )
    proxy = capture_server(plan, provider, 0)
    session = proxy.registry.create(purpose="eval", capture_level="text")
    dsh = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=proxy.app),
        base_url="http://capture",
        headers={"Authorization": f"Bearer {session.session_id}"},
    )
    return provider, dsh


def test_capture_streams_usage_and_tool_fragments_with_controller_only_auth(tmp_path):
    requests = []

    def upstream(request):
        requests.append(request)
        return stream()

    async def go():
        provider, dsh = controller(tmp_path, upstream)
        async with dsh:
            result = await dsh.post("/v1/chat/completions", json=CHAT)
        assert result.status_code == 200, result.text
        assert len(requests) == 1
        assert requests[0].url == "https://api.deepseek.com/chat/completions"
        assert requests[0].headers["Authorization"] == "Bearer test-only-credential"
        sent = json.loads(requests[0].content)
        assert sent["stream"] and sent["stream_options"] == {"include_usage": True}
        assert sent["thinking"] == {"type": "enabled"} and sent["max_tokens"] == 8192
        message = result.json()["choices"][0]["message"]
        assert message["reasoning_content"] == "first next"
        assert message["tool_calls"][0]["function"] == {
            "name": "read_board",
            "arguments": "{}",
        }
        assert provider.usage == [{**USAGE, "nano_usd": 18360}]
        assert b"test-only-credential" not in (tmp_path / "ledger").read_bytes()
        assert "test-only-credential" not in json.dumps(provider.requests) + result.text

    asyncio.run(go())


@pytest.mark.parametrize("experiment", ["calibration", "pilot"])
def test_controller_allows_the_full_ten_minutes_then_cancels(
    tmp_path, monkeypatch, experiment
):
    from runner.live import DeepSeekProvider

    plan = freeze_plan(ROOT / f"experiments/{experiment}.yaml")
    provider = DeepSeekProvider(plan, plan["trials"][0], tmp_path / "ledger", "test")

    with asyncio.Runner() as runner:
        loop = runner.get_loop()
        elapsed = 0
        monkeypatch.setattr(loop, "time", lambda: elapsed)
        trial = loop.create_task(provider.control(asyncio.Event().wait()))
        runner.run(asyncio.sleep(0))
        elapsed = 599
        runner.run(asyncio.sleep(0))
        assert provider.exit is None and not trial.done()
        elapsed = 600
        runner.run(asyncio.sleep(0))
        assert provider.exit == "timeout"
        assert loop.run_until_complete(trial) is None


def test_shared_ledger_blocks_a_racing_call_and_cancels_driver_before_retry(tmp_path):
    async def go():
        started = asyncio.Event()
        release = asyncio.Event()
        cancelled = asyncio.Event()
        calls = []

        async def upstream(request):
            calls.append(request)
            started.set()
            await release.wait()
            return stream()

        async def driver():
            try:
                await asyncio.sleep(60)
            finally:
                cancelled.set()

        first, one = controller(tmp_path, upstream, max_usd=0.30984)
        second, two = controller(tmp_path, upstream, max_usd=1.0)
        async with one, two:
            pending = asyncio.create_task(one.post("/v1/chat/completions", json=CHAT))
            await asyncio.wait_for(started.wait(), 2)
            controlled = asyncio.create_task(second.control(driver()))
            await asyncio.sleep(0)
            denied = await two.post(
                "/v1/chat/completions", json={**CHAT, "stream": True}
            )
            assert denied.status_code == 402
            assert await asyncio.wait_for(controlled, 1) is None
            assert cancelled.is_set() and second.exit == "budget_aborted"
            release.set()
            assert (await pending).status_code == 200
        third, three = controller(tmp_path, upstream)
        async with three:
            assert (
                await three.post("/v1/chat/completions", json=CHAT)
            ).status_code == 402
        assert len(calls) == 1
        assert first.spend_usd == 0.00001836 and third.spend_usd == 0

    asyncio.run(go())


def test_incomplete_usage_keeps_the_full_reservation_across_restarts(tmp_path):
    async def go():
        first, dsh = controller(tmp_path, lambda _: stream(None), max_usd=0.50)
        async with dsh:
            rejected = await dsh.post("/v1/chat/completions", json=CHAT)
            assert rejected.status_code == 402
        assert first.reserved_usd == 0.3098304 and first.spend_usd is None
        assert first.exit == "provider_error"
        second, dsh = controller(tmp_path, lambda _: stream())
        async with dsh:
            assert (
                await dsh.post("/v1/chat/completions", json=CHAT)
            ).status_code == 402
        assert second.exit == "budget_aborted"

    asyncio.run(go())


def test_aborted_live_trial_retains_raw_id_and_excludes_credentials(
    tmp_path, monkeypatch
):
    import io
    import tarfile
    from hashlib import sha256
    from types import SimpleNamespace

    from openenv.harbor import rollout

    from runner.trial import run_trial

    observed = []

    async def harbor(**options):
        assert "DEEPSEEK_API_KEY" not in os.environ
        options["on_trial_created"](
            SimpleNamespace(
                config=SimpleNamespace(trial_name="raw_trial"),
                id="raw_id",
                agent=SimpleNamespace(configure=lambda plan, config: None),
            )
        )
        session = options["registry"].create(purpose="eval", capture_level="text")
        try:
            async with httpx.AsyncClient(
                base_url=options["local_intercept_url"]
            ) as client:
                await client.post(
                    "/v1/chat/completions",
                    json=CHAT,
                    headers={"Authorization": f"Bearer {session.session_id}"},
                )
            await asyncio.sleep(20)
        finally:
            observed.append("stopped")

    monkeypatch.setattr(rollout, "run_rollout", harbor)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-only-credential")
    archive = tmp_path / "plugin.tgz"
    with tarfile.open(archive, "w:gz") as package:
        entry = tarfile.TarInfo(name="package/lib/index.js")
        entry.size = 4
        package.addfile(entry, io.BytesIO(b"test"))
    plan = freeze_plan(SMOKE)
    next(iter(plan["variants"]["build"].values()))["archive_sha256"] = sha256(
        archive.read_bytes()
    ).hexdigest()
    output = tmp_path / "attempt"
    result = run_trial(
        plan, 0, archive, output, live=True, ledger=tmp_path / "ledger", max_usd=0.05
    )
    assert result == json.loads((output / "attempt.json").read_text())
    assert not result["valid"] and result["driver_exit"] == "budget_aborted"
    assert result["trial_id"] == "raw_trial" and result["harbor_id"] == "raw_id"
    assert (
        observed == ["stopped"] and result["spend_usd"] == result["reserved_usd"] == 0
    )
    assert all(
        b"test-only-credential" not in p.read_bytes()
        for p in output.rglob("*")
        if p.is_file()
    )
