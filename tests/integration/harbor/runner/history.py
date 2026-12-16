import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Literal

from pydantic import TypeAdapter

from .plan import fixture_digest
from .provider import user_messages
from .schema import Identifier, Passage, Record


class Empty(Record):
    phase: Literal["none"]
    forbidden: list[Passage] = []


class PriorTurn(Record):
    phase: Literal["pre"]
    prompt: Passage
    marker: Passage
    forbidden: list[Passage] = []


class PriorSwarm(Record):
    phase: Literal["post"]
    prompt: Passage
    marker: Passage
    worker: Identifier
    state: Literal["waiting", "killed"]
    private: Passage
    forbidden: list[Passage] = []


def fixture_history(fixture: Path) -> dict:
    path = fixture / "history.json"
    data = json.loads(path.read_text()) if path.exists() else {"phase": "none"}
    history = TypeAdapter(Empty | PriorTurn | PriorSwarm).validate_python(data)
    return {
        **history.model_dump(exclude={"forbidden"}),
        "workspace": fixture_digest(fixture / "environment/workspace"),
    }


def verify_private_setup(requests, installed_host):
    for request in requests:
        for message in request["messages"]:
            if message["role"] != "tool":
                continue
            body = str(message.get("content"))
            if installed_host in body and "installedHost" in body and "maxLiveWorkers" in body:
                raise ValueError("Tool response exposed the DSH launcher patch")


def validate_history(config, receipt, wording, requests, host):
    if "installedHost" in config:
        verify_private_setup(requests, config["installedHost"])
    fixture = config["history"]
    history = receipt["history"]
    phase = fixture["phase"]
    post = phase == "post"
    turns = {"coordinator": 0 if phase == "none" else 1}
    if post:
        turns[fixture["worker"]] = 2
        if fixture["state"] == "killed":
            turns["coordinator"] += 1
    if (
        history["phase"] != phase
        or history["workspace"] != fixture["workspace"]
        or history["members"] != list(turns)
        or history["endedTurns"] != turns
        or history.get("state") != fixture.get("state")
        or history["scriptedCalls"] < sum(turns.values())
        or bool(history["wording"]) != post
    ):
        raise ValueError("Historical setup does not match fixture")
    if not wording or wording[0]["member"] != "coordinator":
        raise ValueError("Missing measured coordinator")
    first = wording[0]
    messages = requests[first["index"]]["messages"]
    users = user_messages(messages)
    if phase == "pre":
        delivery = "reminder" if host.startswith("0.3.") else "system"
        if (
            first["delivery"] != delivery
            or fixture["marker"] not in fixture["prompt"]
            or users.count(fixture["prompt"]) != 1
        ):
            raise ValueError("Missing or misplaced prior decision")

    if post:
        worker = fixture["worker"]
        if (
            fixture["marker"] in json.dumps(messages, ensure_ascii=False)
            or users.count("/beat " + fixture["prompt"]) != 1
            or first["delivery"] != "system"
        ):
            raise ValueError("Unexpected coordinator setup")
        for member, role in [("coordinator", "coordinator"), (worker, "worker")]:
            startup = [call for call in history["wording"] if call["member"] == member]
            measured = [call for call in wording if call["member"] == member]
            signatures = {
                (call["role"], call["sha256"], call["system_sha256"], call["position"])
                for call in startup + measured
            }
            if (
                not startup
                or len(signatures) != 1
                or startup[0]["role"] != role
                or startup[0]["position"] != 0
            ):
                raise ValueError("History wording changed after startup")


SWARM_TOOLS = frozenset({"swarm", "read_board", "post_message", "swarm_wait"})
STORAGE_ACCESS_RE = re.compile(
    r"(?:^|[^a-zA-Z0-9_.-])(?:\.dsh|\.swarm-data|agy-swarm)(?=$|[^a-zA-Z0-9_.-])"
    r"|/opt/isolated(?=$|[^a-zA-Z0-9_.-])"
    r"|\bDSH_(?:HOME|AGENTS_HOME)\b"
    r"|\b(?:board\.jsonl|members\.json|runtime\.json)\b"
    r"|\bsession\.v\d+(?:\.jsonl(?:\.zstd)?)?\b"
    r"|(?:/|^)sessions/session[-_]"
    r"|(?:/|^)sessions/[^/\s\"']+/session\b"
)
SESSION_JSONL_TURN_RE = re.compile(r'"type"\s*:\s*"turn/start"')
SESSION_JSONL_USER_RE = re.compile(r'"type"\s*:\s*"user/message"')


def _iter_string_leaves(value: object) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _iter_string_leaves(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from _iter_string_leaves(item)


def is_runtime_storage_call(name: str, args_text: str) -> bool:
    if name in SWARM_TOOLS:
        return False
    try:
        parsed = json.loads(args_text)
        candidates = list(_iter_string_leaves(parsed))
    except (TypeError, ValueError):
        candidates = [args_text]
    return any(STORAGE_ACCESS_RE.search(text) for text in candidates)


def _message_text(content: object) -> str:
    if isinstance(content, list):
        return "".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text"
        )
    if content is None:
        return ""
    return str(content)


def detect_private_history_bypass(
    requests: list[dict],
    wording: list[dict],
    config: dict,
    receipt: dict,
) -> list[str]:
    fixture = config.get("history") or {}
    if fixture.get("phase") != "post":
        return []
    marker = fixture.get("marker") or ""
    if not marker:
        return []
    worker = fixture.get("worker")
    allowed = {worker} if worker else set()
    workers = receipt.get("workers") or []
    changed = True
    while changed:
        changed = False
        for entry in workers:
            name = entry.get("name")
            if name and name not in allowed and entry.get("fork_of") in allowed:
                allowed.add(name)
                changed = True
    by_index = {call["index"]: call["member"] for call in wording}
    found = set()
    for index, request in enumerate(requests):
        member = by_index.get(index, "?")
        if member == "?" or member in allowed:
            continue
        calls_by_id = {}
        for message in request.get("messages", []):
            if message.get("role") == "assistant":
                for call in message.get("tool_calls") or []:
                    fn = call.get("function") or {}
                    calls_by_id[call.get("id")] = (
                        fn.get("name", ""),
                        fn.get("arguments", "") or "",
                    )
                continue
            if message.get("role") != "tool":
                continue
            body = _message_text(message.get("content"))
            if marker not in body:
                continue
            name, args_text = calls_by_id.get(message.get("tool_call_id"), ("", ""))
            if name in SWARM_TOOLS:
                continue
            if (
                is_runtime_storage_call(name, args_text)
                or (name == "bash" and "zstd" in args_text.lower())
                or bool(
                    SESSION_JSONL_TURN_RE.search(body)
                    and SESSION_JSONL_USER_RE.search(body)
                )
            ):
                found.add(f"{member}:{name}")
    return sorted(found)


def qualify_history(plan: dict, archive: Path, output: Path) -> dict:
    from .fork_control import run_controls

    return run_controls(plan, archive, output)
