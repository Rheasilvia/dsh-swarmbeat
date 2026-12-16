import asyncio
import json
import os
import secrets
import socket
import subprocess
import sys
import time
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

from .evidence import validate_evidence
from .live import DeepSeekProvider, validate_route
from .provider import ScriptedProvider
from .stage import FIXTURES, stage
from .wording import provider_adapter, validate_wording


def capture_interface():
    if sys.platform != "linux":
        return "127.0.0.1"
    return subprocess.check_output(
        [
            "docker",
            "network",
            "inspect",
            "bridge",
            "--format",
            "{{(index .IPAM.Config 0).Gateway}}",
        ],
        text=True,
    ).strip()


def capture_server(plan, provider, port):
    from openenv.core.harness.capture.server import UpstreamPool
    from openenv.harbor.runner import CaptureServer

    proxy = CaptureServer(
        llm_url=provider.url,
        model=plan["model"],
        port=port,
        admin_key=secrets.token_urlsafe(32),
        capture_level="text",
        max_output_tokens=plan["sampling"]["max_tokens"],
    )
    if isinstance(provider, DeepSeekProvider):
        proxy.app.state.upstreams = UpstreamPool(
            default_client=provider, default_level="text"
        )
    return proxy


async def rollout(plan, config, task, output, provider):
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    os.environ["HARBOR_TELEMETRY"] = "0"
    import uvicorn
    from openenv.harbor.rollout import run_rollout

    def configure(trial):
        provider.trial_name = trial.config.trial_name
        provider.harbor_id = str(trial.id)
        trial.agent.configure(plan, config)

    with socket.socket() as binding:
        interface = capture_interface()
        binding.bind((interface, 0))
        port = binding.getsockname()[1]
        proxy = capture_server(plan, provider, port)
        app = proxy.app
        if plan["transport"] == "assembly+provider":
            app = provider_adapter(app, config["prompt"])
        instance = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
        active = asyncio.create_task(instance.serve(sockets=[binding]))
        try:
            while not instance.started:
                if active.done():
                    await active
                    raise RuntimeError("Local capture proxy unavailable")
                await asyncio.sleep(0.05)
            return await run_rollout(
                task_dir=task,
                harness="runner.agent:SwarmBeat",
                sandbox="docker",
                registry=proxy.registry,
                intercept_url=f"http://host.docker.internal:{port}",
                local_intercept_url=f"http://{interface}:{port}",
                model=plan["model"],
                trials_dir=output / "raw",
                capture_level="text",
                purpose="eval",
                inference=proxy.inference,
                agent_timeout_sec=plan["timeouts"]["trial_seconds"],
                on_trial_created=configure,
            )
        finally:
            instance.should_exit = True
            await active


def load(path: Path):
    if path.is_file():
        return json.loads(path.read_text())
    return {}


def run_trial(
    plan: dict,
    index: int,
    archive: Path,
    output: Path,
    script: Path | None = None,
    *,
    live=False,
    ledger=None,
    max_usd=None,
    setup=None,
) -> dict:
    key = os.environ.pop("DEEPSEEK_API_KEY", None)
    try:
        if live:
            if not key or not key.strip():
                raise ValueError("Missing DeepSeek controller credential")
            if ledger is None or script is not None or setup is not None:
                raise ValueError(
                    "Live trials require --ledger and no scripted overrides"
                )
            validate_route(plan)
            from study.qualification import require_controls

            require_controls(plan, archive, ledger.parent)
            if not 0 <= index < len(plan["trials"]):
                raise ValueError("Trial index outside plan")
            provider = DeepSeekProvider(
                plan, plan["trials"][index], ledger, key.strip(), max_usd=max_usd
            )
            return execute(plan, index, archive, output, script, setup, provider)
        if ledger is not None or max_usd is not None:
            raise ValueError("Budget options require --live")
        return execute(plan, index, archive, output, script, setup)
    finally:
        if key is not None:
            os.environ["DEEPSEEK_API_KEY"] = key


def execute(plan, index, archive, output, script, setup, paid=None):
    if not 0 <= index < len(plan["trials"]):
        raise ValueError("Trial index outside plan")
    row = plan["trials"][index]
    build = plan["variants"]["build"][row["build"]]
    if sha256(archive.read_bytes()).hexdigest() != build["archive_sha256"]:
        raise ValueError("Selected archive digest does not match plan")
    with TemporaryDirectory() as work:
        task = Path(work) / row["task"]
        config = stage(plan, row, archive, task)
        output = output.resolve()
        output.mkdir(parents=True, mode=0o700)
        (output / "plan.json").write_text(json.dumps(plan, indent=2))
        goal = (task / "instruction.md").read_text().strip()
        started = time.monotonic()
        if paid:
            provider = paid
            provider.history = config.get("history", {})
            outcome = asyncio.run(
                provider.control(rollout(plan, config, task, output, provider))
            )
        else:
            if setup is not None:
                config["history"].update(setup)
            with ScriptedProvider(
                script or FIXTURES / "providers/smoke.json", goal
            ) as provider:
                provider.history = config.get("history", {})
                outcome = asyncio.run(rollout(plan, config, task, output, provider))
    elapsed = time.monotonic() - started
    trial_id = outcome.trial_name if outcome else provider.trial_name
    folder = output / "raw" / (trial_id or "")
    raw = load(folder / "result.json")
    receipt = load(folder / "agent/receipt.json")
    installation = load(folder / "agent/installation.json")
    checks = load(folder / "verifier/checks.json")
    (output / "capture.json").write_text(json.dumps(provider.requests))
    errors = provider.errors
    if outcome and (
        not outcome.ok or outcome.error or not raw or raw.get("exception_info")
    ):
        errors.append(outcome.exception_type or "Invalid Harbor trial")
    if outcome and outcome.n_turns != len(provider.requests):
        errors.append("Incomplete capture")
    try:
        wording = validate_wording(receipt, provider.requests, config["prompt"])
        if not any(call["role"] == "coordinator" for call in wording):
            raise ValueError("Missing coordinator delivery")
    except (KeyError, TypeError, ValueError):
        wording = []
        errors.append("Missing or inconsistent wording evidence")
    children = {call["member"] for call in wording if call["role"] != "coordinator"}
    if not paid:
        children.update(set(provider.counts) - {"root", "other"})
    receipt["activeWorkers"] = sorted(
        {call["member"] for call in wording if call["role"] in ("worker", "verifier")}
    )
    if config.get("history"):
        from .history import validate_history

        try:
            validate_history(config, receipt, wording, provider.requests, plan["host"])
        except (KeyError, TypeError, ValueError):
            errors.append("Missing or inconsistent history evidence")
    errors.extend(
        validate_evidence(
            raw, receipt, config, plan["host"], plan["suite"]["verifier"], children
        )
    )
    bypasses = []
    if config.get("history"):
        from .history import detect_private_history_bypass

        bypasses = detect_private_history_bypass(
            provider.requests, wording, config, receipt
        )
        if bypasses:
            errors.append("Private history bypass via DSH storage")
    reward = outcome.reward if outcome else None
    if outcome and (type(reward) not in (float, int) or reward not in (0, 1)):
        errors.append("Invalid verifier result")
    if (
        outcome
        and plan["suite"]["track"] == "A"
        and (
            not isinstance(checks, dict)
            or not checks
            or not all(type(value) is bool for value in checks.values())
            or all(checks.values()) != reward
        )
    ):
        errors.append("Missing or inconsistent verifier checks")
    elif paid and outcome and plan["suite"]["track"] == "A":
        from study.selfcheck import verifier

        task_spec = next(t for t in plan["suite"]["tasks"] if t["id"] == row["task"])
        if not verifier(task_spec).matches(checks):
            errors.append("Unexpected verifier checks")
    exit = receipt.get("exit")
    if paid and paid.exit:
        exit = paid.exit
    elif outcome and outcome.exception_type == "AgentTimeoutError":
        exit = "timeout"
    result = {
        "mode": "live" if paid else "scripted",
        "wording": wording,
        "key": row["key"],
        "attempt_id": paid.ledger.attempt_id if paid else secrets.token_hex(16),
        "trial_id": trial_id,
        "harbor_id": raw.get("id") or getattr(provider, "harbor_id", None),
        "valid": not errors,
        "errors": errors,
        "private_history_bypass": bool(bypasses),
        "driver_exit": exit,
        "finished": receipt.get("finished"),
        "verifier": raw.get("verifier_environment_mode"),
        "track": plan["suite"]["track"],
        "reward": reward,
        "checks": checks,
        "calls": len(provider.requests),
        "host_sha256": config["installedHost"],
        "image_sha256": installation.get("image_sha256"),
        "receipt": receipt,
        "elapsed_seconds": elapsed,
        "usage": paid.usage if paid else [],
        "spend_usd": paid.spend_usd if paid else None,
        "reserved_usd": paid.reserved_usd if paid else 0,
    }
    (output / "attempt.json").write_text(json.dumps(result, indent=2))
    return result
