import json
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
        delivery = "reminder" if host == "0.3.0-rc.1" else "system"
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


def qualify_history(plan: dict, archive: Path, output: Path) -> dict:
    from .fork_control import run_controls

    return run_controls(plan, archive, output)
