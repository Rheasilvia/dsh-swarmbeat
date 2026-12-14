import json
from hashlib import sha256
from pathlib import Path
from tempfile import mkdtemp

from .plan import freeze_plan
from .stage import FIXTURES, ROOT
from .trial import run_trial

MARKER = "FORK-SOURCE-714"


def observations(mode: str, trial: dict, requests: list[dict]) -> dict:
    root = [
        requests[call["index"]]["messages"]
        for call in trial["wording"]
        if call["member"] == "coordinator"
    ]
    worker = next(
        requests[call["index"]]["messages"]
        for call in trial["wording"]
        if call["member"] == "reviewer"
    )
    first = next(call for message in root[1] for call in message.get("tool_calls", []))
    tool = first["function"]
    add = json.loads(tool["arguments"])
    if tool["name"] != "swarm" or add["action"] != "add" or add["name"] != "reviewer":
        raise ValueError("Missing scripted add request")
    result = next(
        json.loads(message["content"])
        for message in root[1]
        if message.get("tool_call_id") == first["id"]
    )
    users = [str(message["content"]) for message in worker if message["role"] == "user"]
    (child,) = trial["receipt"]["workers"]
    return {
        "trial_id": trial["trial_id"],
        "reward": trial["reward"],
        "requested": add.get("fork"),
        "reported": child["fork_of"],
        "rejected": result.get("ok") is False and result.get("code") == "no_ended_turn",
        "sourcePrefixSize": child["sourcePrefixSize"],
        "inheritedEventCount": child["inheritedEventCount"],
        "samePrefix": child["samePrefix"],
        "seeded": child["seeded"],
        "marker": any(MARKER in text for text in users),
        "notice": any("<fork_notice>" in text for text in users),
    }


def require_control(mode: str, evidence: dict) -> None:
    fork = mode == "fork"
    empty = mode == "empty"
    size = evidence["sourcePrefixSize"]
    if (
        evidence["requested"] != (None if mode == "cold" else "coordinator")
        or evidence["reported"] != ("coordinator" if fork else None)
        or evidence["rejected"] is not empty
        or type(size) is not int
        or (size == 0) != empty
        or size < 0
        or evidence["inheritedEventCount"] != (size if fork else 0)
        or evidence["samePrefix"] is not (fork or empty)
        or any(evidence[field] is not fork for field in ("seeded", "marker", "notice"))
    ):
        raise ValueError(f"Fork protocol control failed: {mode}")


def run_controls(plan: dict, archive: Path, output: Path) -> dict:
    digest = sha256(archive.read_bytes()).hexdigest()
    selected = next(
        (
            row
            for row in plan["trials"]
            if plan["variants"]["build"][row["build"]]["archive_sha256"] == digest
        ),
        None,
    )
    if selected is None:
        raise ValueError("Unrecognized build for fork qualification")
    smoke = freeze_plan(ROOT / "experiments/qualified-smoke.yaml")
    row = {
        **selected,
        "task": "smoke",
        "task_sha256": smoke["trials"][0]["task_sha256"],
    }
    controls = {}
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    for mode in ("fork", "cold", "empty"):
        probe = {
            **plan,
            "suite": smoke["suite"],
            "trials": [{**row, "key": f"protocol/{mode}/{selected['key']}"}],
        }
        script = json.loads((FIXTURES / "providers/smoke.json").read_text())
        if mode == "empty":
            script["root"].insert(0, json.loads(json.dumps(script["root"][0])))
        if mode != "cold":
            script["root"][0]["args"]["fork"] = "coordinator"
        setup = (
            {}
            if mode == "empty"
            else {
                "phase": "pre",
                "marker": MARKER,
                "prompt": "Remember this private marker " + MARKER,
            }
        )
        folder = Path(mkdtemp(prefix=mode + "-", dir=output))
        replies = folder / "script.json"
        replies.write_text(json.dumps(script))
        trial = run_trial(probe, 0, archive, folder / "attempt", replies, setup=setup)
        if not trial["valid"] or not trial["finished"]:
            raise ValueError(f"Invalid history control {mode}: {trial['errors']}")
        requests = json.loads((folder / "attempt/capture.json").read_text())
        try:
            control = observations(mode, trial, requests)
        except (IndexError, KeyError, StopIteration, TypeError, ValueError) as error:
            raise ValueError(f"Missing fork control evidence: {mode}") from error
        (folder / "evidence.json").write_text(json.dumps(control, indent=2))
        require_control(mode, control)
        controls[mode] = control
    return {"host": plan["host"], "archive_sha256": digest, "controls": controls}
