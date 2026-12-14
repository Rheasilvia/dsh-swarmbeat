import asyncio
import json
import os
import secrets
import socket
import subprocess
import sys
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

from .evidence import validate_evidence
from .provider import ScriptedProvider
from .stage import FIXTURES, stage
from .wording import provider_adapter, validate_wording


def capture_interface():
    if sys.platform != "linux":
        return "127.0.0.1"
    return subprocess.check_output(
        ["docker", "network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"],
        text=True,
    ).strip()


async def rollout(plan, config, task, output, provider):
    os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
    os.environ["HARBOR_TELEMETRY"] = "0"
    import uvicorn
    from openenv.harbor.rollout import run_rollout
    from openenv.harbor.runner import CaptureServer

    with socket.socket() as binding:
        interface = capture_interface()
        binding.bind((interface, 0))
        port = binding.getsockname()[1]
        proxy = CaptureServer(
            llm_url=provider.url,
            model=plan["model"],
            port=port,
            admin_key=secrets.token_urlsafe(32),
            capture_level="text",
            max_model_calls=64,
        )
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
                on_trial_created=lambda trial: trial.agent.configure(plan, config),
            )
        finally:
            instance.should_exit = True
            await active


def load(path: Path):
    if path.is_file():
        return json.loads(path.read_text())
    return {}


def run_trial(plan: dict, index: int, archive: Path, output: Path, script: Path | None = None) -> dict:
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
        with ScriptedProvider(script or FIXTURES / "providers/smoke.json", goal) as provider:
            outcome = asyncio.run(rollout(plan, config, task, output, provider))
    folder = output / "raw" / outcome.trial_name
    raw = load(folder / "result.json")
    receipt = load(folder / "agent/receipt.json")
    (output / "capture.json").write_text(json.dumps(provider.requests))
    errors = provider.errors
    if not outcome.ok or outcome.error or not raw or raw.get("exception_info"):
        errors.append(outcome.exception_type or "Invalid Harbor trial")
    children = set(provider.counts) - {"root", "other"}
    errors.extend(validate_evidence(
        raw, receipt, config, plan["host"], plan["suite"]["verifier"], children
    ))
    if not provider.counts["root"] or outcome.n_turns != sum(provider.counts.values()):
        errors.append("Incomplete capture")
    try:
        wording = validate_wording(receipt, provider.requests, config["prompt"])
    except (KeyError, TypeError, ValueError):
        wording = []
        errors.append("Missing or inconsistent wording evidence")
    result = {
        "wording": wording,
        "key": row["key"],
        "trial_id": outcome.trial_name,
        "harbor_id": raw.get("id"),
        "valid": not errors,
        "errors": errors,
        "driver_exit": "timeout" if outcome.exception_type == "AgentTimeoutError" else receipt.get("exit"),
        "finished": receipt.get("finished"),
        "verifier": raw.get("verifier_environment_mode"),
        "track": plan["suite"]["track"],
        "reward": outcome.reward,
        "calls": outcome.n_turns,
        "host_sha256": config["installedHost"],
        "receipt": receipt,
    }
    (output / "attempt.json").write_text(json.dumps(result, indent=2))
    return result
