import argparse
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tomllib
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

import tomli_w
from aiohttp import web

import validation
from model import MODEL, Budget, Controller

HERE = Path(__file__).resolve().parent
FIXTURE = HERE.parents[2] / "fixtures/harbor/quotas"


def host_pins(types):
    versions = []
    for line in ("03", "04"):
        package = json.loads((types / f"dsh-{line}" / "package.json").read_bytes())
        version = package["devDependencies"]["@deepseek-ai/dsh-agent"]
        if not re.fullmatch(rf"0\.{int(line)}\.[0-9]+(?:-[a-z0-9.-]+)?", version):
            raise ValueError(f"Invalid DSH {line} SDK pin")
        versions.append(version)
    return tuple(versions)


HOSTS = host_pins(HERE.parents[3] / "types")


def arguments(argv):
    parser = argparse.ArgumentParser(description="One isolated SwarmBeat Harbor trial", allow_abbrev=False)
    parser.add_argument("--host", choices=HOSTS, required=True)
    parser.add_argument("--plugin", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--scripted", action="store_true")
    mode.add_argument("--live", action="store_true")
    parser.add_argument("--validation", choices=sorted(validation.TASKS))
    parser.add_argument("--max-usd")
    args = parser.parse_args(argv)
    if args.validation and not args.live:
        parser.error("Held-out validation requires a live provider")
    if args.live != (args.max_usd is not None):
        parser.error("--live and --max-usd are required together")
    if args.live:
        try:
            args.max_usd = Decimal(args.max_usd)
            if not args.max_usd.is_finite() or not 0 < args.max_usd <= 1:
                raise InvalidOperation
        except InvalidOperation:
            parser.error("Expected a positive USD limit up to $1 per trial")
    return args


def summarize(receipt, reward, errors=()):
    if "invalid_driver_receipt" in errors:
        receipt = {}
    reviews = None if "review_evidence_mismatch" in errors else receipt.get("reviews")
    accepted = sum(review["status"] == "accepted" for review in reviews) if reviews is not None else None
    return {
        "closed": None if "closure_evidence_mismatch" in errors else receipt.get("closed"),
        "independentRequired": len(reviews) if reviews is not None else None,
        "independentAccepted": accepted,
        "accepted": accepted == len(reviews) if reviews else None,
        "reward": reward,
    }


def valid_quota_grade(checks, reward):
    if set(checks) == {"scope"} and checks["scope"] is False:
        return reward == 0
    required = {"scope", "product_unchanged", "failing_requests", "candidate_selection", "defect_class"}
    if set(checks) != required or not all(type(value) is bool for value in checks.values()):
        return False
    return reward in (0, 1) and reward == all(checks.values())


def record(value):
    return value if isinstance(value, dict) else {}


def records(rows, **fields):
    return isinstance(rows, list) and all(
        isinstance(row, dict) and all(type(row.get(key)) is kind for key, kind in fields.items())
        for row in rows
    )


def accepted_evidence(task, snapshot):
    owner, reviewer = task["owner"], task["reviewer_id"]
    current = task["active_submission_id"]
    if not owner or not reviewer or owner == reviewer or not current:
        return False
    if task["state"] != "done" or current != task["accepted_submission_id"]:
        return False

    def matches(entry):
        return entry["task_id"] == task["id"] and entry.get("assignment_version") == task["assignment_version"]

    submissions = [s for s in snapshot.get("submissions", []) if s["id"] == current]
    verdicts = [v for v in snapshot.get("verdicts", []) if v["submission_id"] == current]
    return bool(submissions and verdicts) and all(
        matches(s) and s["submitted_by"] == owner and (s.get("acceptance") or "") == (task.get("acceptance") or "")
        for s in submissions
    ) and all(
        matches(v) and v["reviewer_id"] == reviewer and v["decision"] == "accepted" for v in verdicts
    )


def review_session(members, name, role):
    matches = [m for m in members if isinstance(m, dict) and m.get("name") == name]
    if len(matches) != 1 or not isinstance(name, str) or not name.strip():
        return None
    member = matches[0]
    requests = member.get("requests")
    if member.get("role") != role or member.get("valid") is not True or type(requests) is not int or requests < 1:
        return None
    permissions = member.get("permissions")
    if not isinstance(permissions, dict) or permissions.get("approval") != "never":
        return None
    session, preset, sandbox = permissions.get("id"), permissions.get("preset"), permissions.get("sandbox")
    if not isinstance(session, str) or not session.strip() or not isinstance(preset, str) or not preset.strip():
        return None
    if role == "verifier":
        if member.get("confinement") != "verified" or sandbox != "read-only" or preset in ("auto", "danger-full-access"):
            return None
    elif sandbox != "danger-full-access" or preset != "danger-full-access":
        return None
    return session


def matches_review(review, task, snapshot, members):
    fields = {"owner": "owner", "reviewer": "reviewer_id", "assignment": "assignment_version",
              "submission": "active_submission_id", "accepted": "accepted_submission_id"}
    if any(name not in review or key not in task or review[name] != task[key] for name, key in fields.items()):
        return False
    if review["status"] in ("open", "pending"):
        return not accepted_evidence(task, snapshot)
    if review["status"] != "accepted" or not accepted_evidence(task, snapshot) or not isinstance(members, list):
        return False
    author = review_session(members, task["owner"], "worker")
    verifier = review_session(members, task["reviewer_id"], "verifier")
    return author is not None and verifier is not None and author != verifier


def matches_reviews(receipt, snapshot):
    reviews = receipt.get("reviews")
    tasks = record(snapshot).get("tasks")
    if not (
        records(reviews, id=str, status=str, assignment=int)
        and records(tasks, id=str, review_policy=str, state=str, assignment_version=int)
        and records(snapshot.get("submissions", []), id=str, task_id=str, submitted_by=str)
        and records(snapshot.get("verdicts", []), submission_id=str, task_id=str, reviewer_id=str, decision=str)
    ):
        return False
    independent = [t for t in tasks if t["review_policy"] == "independent"]
    by_id = {t["id"]: t for t in independent}
    return (
        len(independent) == len(by_id) == len(reviews) and set(by_id) == {r["id"] for r in reviews}
        and all(matches_review(r, by_id[r["id"]], snapshot, receipt.get("members")) for r in reviews)
    )


def closing_post(post):
    route = record(post.get("route"))
    if route.get("selectors") != [] or route.get("targets") != []:
        return False
    text = post.get("text")
    if post.get("agent") != "coordinator" or not isinstance(text, str):
        return False
    if text.startswith("[done]") and "@" not in text:
        return True
    parsed = subprocess.run(
        ["node", "--import", "tsx", str(HERE / "mentions.ts")],
        input=json.dumps(text), text=True, cwd=HERE.parents[3], capture_output=True, timeout=10,
    )
    return parsed.returncode == 0 and parsed.stdout == "true"


def matches_closure(closed, posts, events):
    if type(closed) is not bool or not records(posts, seq=int) or not records(events, type=str):
        return False
    round_start = 0
    finishes = []
    for event in events:
        if event["type"] == "swarm_reopened":
            round_start = event.get("board_seq")
            finishes.clear()
        elif event["type"] == "swarm_finished":
            finishes.append(event)
    if not closed:
        return not finishes
    if len(finishes) != 1:
        return False
    finish = finishes[0]
    data = record(finish.get("data"))
    done, head = data.get("done_seq"), finish.get("board_seq")
    linked = [p for p in posts if p["seq"] == done]
    return (
        all(type(n) is int for n in (round_start, done, head)) and 0 <= round_start < done <= head
        and finish.get("actor") == "coordinator" and data.get("finished") is True
        and len(linked) == 1 and closing_post(linked[0])
    )


def verify_records(receipt, snapshot, posts, events):
    errors = []
    if not matches_reviews(receipt, snapshot):
        errors.append("review_evidence_mismatch")
    if not matches_closure(receipt.get("closed"), posts, events):
        errors.append("closure_evidence_mismatch")
    return errors


def stage(task, args):
    env = task / "environment"
    dockerfile = (HERE / "Dockerfile").read_text().replace("@HOST@", args.host)
    if args.validation:
        base = validation.prepare(args.validation, task)
        env.mkdir()
        config = tomllib.loads((task / "task.toml").read_text())
        del config["environment"]["docker_image"]
        config["verifier"].update(environment_mode="shared", network_mode="public")
        dockerfile += f"""FROM {base}
ENV DSH_TELEMETRY_DISABLED=1 HOME=/opt/isolated DSH_HOME=/opt/isolated/.dsh DSH_AGENTS_HOME=/opt/isolated/.agents
ENV PATH=/opt/cli/node_modules/.bin:$PATH
COPY --from=harness /opt/ /opt/
COPY --from=harness /usr/local/bin/node /opt/cli/node_modules/.bin/node
RUN test "$(dsh --version)" = "{args.host}"
"""
    else:
        shutil.copytree(FIXTURE / "environment/workspace", env / "workspace")
        shutil.copytree(FIXTURE / "tests", task / "tests")
        shutil.copyfile(FIXTURE / "instruction.md", task / "instruction.md")
        config = tomllib.loads((FIXTURE / "task.toml").read_text())
        verifier = config["verifier"]
        if verifier["network_mode"] != "no-network" or verifier["environment_mode"] != "separate":
            raise ValueError("An isolated offline verifier is required")
        dockerfile += (FIXTURE / "environment/Dockerfile").read_text()
    shutil.copyfile(HERE / "driver.ts", env / "driver.ts")
    shutil.copyfile(args.plugin, env / "plugin.tgz")
    (env / "Dockerfile").write_text(dockerfile)
    for phase in ("environment", "agent"):
        config[phase].update(network_mode="allowlist", allowed_hosts=["host.docker.internal"])
    compose = "  main:\n    platform: linux/amd64\n" if args.validation else ""
    if sys.platform == "linux":
        compose += ('  harbor-docker-egress-control-sidecar:\n'
                    '    extra_hosts: ["host.docker.internal:host-gateway"]\n')
    if compose:
        (env / "docker-compose.yaml").write_text("services:\n" + compose)
    (task / "task.toml").write_text(tomli_w.dumps(config))
    shutil.copyfile(task / "task.toml", args.out / "task.toml")
    with tarfile.open(env / "plugin.tgz") as bundle:
        return sha256(bundle.extractfile("package/lib/index.js").read()).hexdigest()


async def trial_for(args, task, controller):
    from harbor.models.trial.config import TrialConfig
    from harbor.trial.trial import Trial

    digest = stage(task, args)
    plugin_digest = sha256((task / "environment/plugin.tgz").read_bytes()).hexdigest()
    config = TrialConfig(
        task={"path": task}, trials_dir=args.out, environment={"type": "docker"},
        agent={"import_path": "adapter:SwarmBeat", "model_name": MODEL, "skip_model_parsing": True},
    )
    trial = await Trial.create(config)
    app = web.Application(client_max_size=16 * 1024 * 1024)
    app.router.add_post("/v1/chat/completions", controller.respond)
    server = web.AppRunner(app, access_log=None)
    await server.setup()
    try:
        host = "127.0.0.1"
        if sys.platform == "linux":
            host = subprocess.check_output(
                ["docker", "network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"],
                text=True,
            ).strip()
        await web.TCPSite(server, host, 0).start()
        trial.agent.configure(args.host, digest, server.addresses[0][1], controller.token,
                              task.name, trial.task.config.agent.timeout_sec)
        run = asyncio.create_task(trial.run())
        halt = asyncio.create_task(controller.stopped.wait())
        try:
            await asyncio.wait((run, halt), return_when=asyncio.FIRST_COMPLETED)
        finally:
            run.cancel()
            halt.cancel()
            await asyncio.gather(run, halt, return_exceptions=True)
        return args.out / config.trial_name, plugin_digest
    finally:
        await server.cleanup()
        await controller.close()


def read(path):
    try:
        return json.loads(path.read_text())
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}


def main(args):
    os.environ.update(HARBOR_TELEMETRY="0", LITELLM_LOCAL_MODEL_COST_MAP="True")
    key = os.environ.pop("DEEPSEEK_API_KEY", "").strip()
    if args.scripted:
        key = ""
    if args.live and not key:
        raise SystemExit("Missing DEEPSEEK_API_KEY on the controller")
    from scripted import Script

    args.out = args.out.resolve()
    args.out.mkdir(mode=0o700, parents=True)
    budget = Budget(args.max_usd, args.out) if args.live else None
    script = None if args.live else Script((FIXTURE / "solution/verdict.json").read_text())
    controller = Controller(key, budget, script)
    with TemporaryDirectory() as work:
        folder, plugin_digest = asyncio.run(trial_for(args, Path(work) / (args.validation or "quotas"), controller))
    raw = record(read(folder / "result.json"))
    receipt = record(read(folder / "agent/receipt.json"))
    checks = record(read(folder / "verifier/checks.json"))
    grade = record(raw.get("verifier_result"))
    reward = record(grade.get("rewards")).get("reward")
    verifier = raw.get("verifier_environment_mode")
    errors = [e for e in (controller.error, record(raw.get("exception_info")).get("exception_type")) if e]
    if args.validation:
        if verifier != "shared" or reward not in (0, 1):
            errors.append("invalid_shared_verification")
            reward = None
    elif verifier != "separate" or not valid_quota_grade(checks, reward):
        errors.append("invalid_verification")
        reward = None
    if receipt.get("valid") is not True or record(raw.get("agent_info")).get("version") != args.host:
        errors.append("invalid_driver_receipt")
    else:
        errors.extend(verify_records(receipt, read(folder / "agent/tasks.json"),
                                     read(folder / "agent/board.json"), read(folder / "agent/events.json")))
    if budget and budget.pending:
        errors.append("unsettled")
    if args.live and (not budget.calls or not budget.spent):
        errors.append("missing_real_inference")
    verdict = summarize(receipt, reward, errors)
    reviewed = verdict["accepted"] or (args.live and verdict["independentRequired"] == 0)
    passed = bool(not errors and verdict["closed"] and reviewed and reward == 1)
    summary = {
        "liveTaskPassed": args.live and passed,
        "environmentComplete": not errors,
        "lastObserved": read(folder / "agent/progress.json") if not receipt else None,
        "task": args.validation or "quotas",
        "split": "validation" if args.validation else "test",
        "horizon": validation.TASKS[args.validation]["horizon"] if args.validation else None,
        "revision": validation.REVISION if args.validation else None,
        "trial": folder.name, "host": args.host, "mode": "live" if args.live else "scripted",
        "pluginSha256": plugin_digest,
        "driverExit": receipt.get("exit"), "command": receipt.get("command"),
        "verifier": verifier, "checks": checks, "calls": controller.calls, "errors": errors,
        **verdict, **(budget.summary() if budget else {}),
    }
    text = json.dumps(summary, indent=2)
    (args.out / "summary.json").write_text(text + "\n")
    print(text)
    return int(not passed)


if __name__ == "__main__":
    sys.exit(main(arguments(sys.argv[1:])))
