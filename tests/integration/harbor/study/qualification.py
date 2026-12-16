import json
import re
import sqlite3
from collections import Counter
from contextlib import closing
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

from runner.evidence import validate_evidence
from runner.plan import fingerprint, freeze_plan
from runner.report import read_attempt
from runner.stage import ROOT

from .screen import readiness
from .selfcheck import check_fixtures, verifier


@dataclass(frozen=True)
class Observation:
    accepted: bool | None = None
    timeout: bool = False
    unresolved_usage: bool = False
    bypass: bool = False


def valid_driver(plan, row, raw, record):
    result = json.loads((raw / "result.json").read_text())
    receipt = json.loads((raw / "agent/receipt.json").read_text())
    config = {
        "installedHost": record["host_sha256"],
        "maxLiveWorkers": plan["variants"]["config"][row["config"]]["maxLiveWorkers"],
    }
    children = {
        call["member"] for call in record["wording"] if call["role"] != "coordinator"
    }
    receipt["activeWorkers"] = sorted(
        {
            call["member"]
            for call in record["wording"]
            if call["role"] in ("worker", "verifier")
        }
    )
    return (
        re.fullmatch(r"[a-f0-9]{64}", config["installedHost"]) is not None
        and receipt == record["receipt"]
        and receipt["exit"] == record["driver_exit"]
        and not validate_evidence(
            result, receipt, config, plan["host"], plan["suite"]["verifier"], children
        )
    )


def observation(plan, row, folder, seen) -> Observation:
    try:
        _, evidence = read_attempt(folder, plan, {row["key"]: row})
        record = json.loads((folder / "attempt.json").read_text())
        identifiers = {
            (field, evidence[field])
            for field in ("attempt_id", "trial_id", "harbor_id")
        }
        if (
            record["mode"] != "live"
            or not all(value for _, value in identifiers)
            or seen.intersection(identifiers)
            or not evidence["calls"]
        ):
            return Observation()
        seen.update(identifiers)
        timeout = (
            evidence["driver_exit"] == "timeout"
            and record["valid"] is False
            and record["reward"] is None
            and evidence["elapsed_seconds"] >= plan["timeouts"]["trial_seconds"]
            and not {"Trial deadline expired", "AgentTimeoutError"}.isdisjoint(
                record["errors"]
            )
        )
        unresolved = evidence["spend_usd"] is None or evidence["reserved_usd"] != 0
        if timeout or unresolved:
            return Observation(timeout=timeout, unresolved_usage=unresolved)
        bypass = (
            record.get("private_history_bypass") is True
            and record["valid"] is False
            and record["errors"] == ["Private history bypass via DSH storage"]
            and not unresolved
            and evidence["driver_exit"] in ("finished", "stalled_without_done")
        )
        if bypass:
            return Observation(bypass=True)
        raw = folder / "raw" / evidence["trial_id"]
        checks = record["checks"]
        original = json.loads((raw / "verifier/checks.json").read_text())
        task = next(
            task for task in plan["suite"]["tasks"] if task["id"] == row["task"]
        )
        if (
            evidence["accepted"] is not None
            and not record["errors"]
            and record["verifier"] == plan["suite"]["verifier"]
            and checks == original
            and all(
                type(value) is bool for value in (*checks.values(), *original.values())
            )
            and verifier(task).matches(checks)
            and all(checks.values()) == evidence["accepted"]
            and valid_driver(plan, row, raw, record)
        ):
            return Observation(accepted=evidence["accepted"])
    except (AttributeError, KeyError, OSError, TypeError, ValueError):
        return Observation()
    return Observation()


def calibration_summary(plan: dict, folder: Path, *, in_flight=frozenset()) -> dict:
    values = {task["id"]: [] for task in plan["suite"]["tasks"]}
    seen = set()
    out_of_order = set()
    for index, row in enumerate(plan["trials"]):
        directory = folder / str(index)
        if index not in in_flight and directory.exists():
            samples = values[row["task"]]
            prior = {sample.accepted for sample in samples}
            if row["repetition"] != len(samples) + 1 or {True, False} <= prior:
                out_of_order.add(row["task"])
            samples.append(observation(plan, row, directory, seen))
    samples = {
        task: [
            sample.accepted
            for sample in rows
            if (not sample.timeout and not sample.bypass) or sample.unresolved_usage
        ]
        for task, rows in values.items()
    }
    result = {}
    for task, status in readiness(values, samples).items():
        rows = values[task]
        unstarted = plan["repetitions"] - len(rows)
        if task in out_of_order or (status != "ready" and unstarted):
            status = "incomplete"
        accepted = samples[task].count(True)
        failed = samples[task].count(False)
        valid = accepted + failed
        result[task] = {
            "status": status,
            "out_of_order": task in out_of_order,
            "attempted": len(rows),
            "unstarted": unstarted,
            "invalid": len(rows) - valid,
            "timeouts": sum(sample.timeout for sample in rows),
            "bypasses": sum(sample.bypass for sample in rows),
            "unresolved_usage": sum(sample.unresolved_usage for sample in rows),
            "accepted": accepted,
            "failed": failed,
            "valid": valid,
        }
    return result


def require_eligible_evidence(summary: dict) -> None:
    if any(
        row["out_of_order"]
        or row["unresolved_usage"]
        or row["invalid"] > row["timeouts"] + row["bypasses"]
        for row in summary.values()
    ):
        raise ValueError("Corrupt or incomplete calibration evidence")


def require_current_pilot(plan: dict) -> None:
    current = freeze_plan(ROOT / "experiments/calibration.yaml")
    if not current.get("pilot_plan_id") or plan != current:
        raise ValueError("Calibration must match the current frozen pilot")


def read_calibration(plan: dict, folder: Path) -> dict:
    require_current_pilot(plan)
    manifest = folder / "plan.json"
    if not manifest.is_file() or json.loads(manifest.read_text()) != plan:
        raise ValueError("Missing or incompatible calibration plan")
    control = folder / "replay_key.txt"
    if not control.is_file() or control.read_text() != replay_key(plan):
        raise ValueError("Missing or stale calibration replay key")
    result = calibration_summary(plan, folder)
    require_eligible_evidence(result)
    ledger = folder.parent / "usage.sqlite"
    if not ledger.is_file():
        raise ValueError("Missing calibration ledger")
    expected = Counter()
    slots = {str(index) for index in range(len(plan["trials"]))}
    for path in folder.glob("*/attempt.json"):
        if path.parent.name not in slots:
            raise ValueError("Found unexpected calibration attempts")
        trial = json.loads(path.read_text())
        for charge in trial["usage"]:
            expected[trial["key"], trial["attempt_id"], charge["nano_usd"]] += 1
    with closing(sqlite3.connect(ledger)) as db:
        recorded = Counter(
            db.execute(
                "SELECT cell,attempt,charged FROM calls WHERE plan=?",
                (plan["plan_id"],),
            )
        )
    if not expected or expected != recorded:
        raise ValueError("Mismatched calibration ledger")
    return result


def verify_replay(plan: dict, traces: dict) -> None:
    blocks = {}
    for row in plan["trials"]:
        signature = traces.get(row["key"])
        if not signature:
            raise ValueError("Scripted replay incomplete")
        if signature != blocks.setdefault(row["block"], signature):
            raise ValueError(f"Scripted request alignment failed for {row['block']}")


def control_key(plan: dict, archive: Path) -> str:
    digest = sha256(archive.read_bytes()).hexdigest()
    if digest not in {x["archive_sha256"] for x in plan["variants"]["build"].values()}:
        raise ValueError("Unrecognized archive digest")
    return replay_key(plan)


def replay_key(plan: dict) -> str:
    sources = {
        path.relative_to(ROOT).as_posix(): sha256(path.read_bytes()).hexdigest()
        for area in ("runner", "dsh", "study")
        for path in sorted((ROOT / area).rglob("*"))
        if path.is_file()
        and "__pycache__" not in path.parts
        and path != ROOT / "study/report.py"
        and path.name != "__main__.py"
    }
    return fingerprint([plan["plan_id"], plan["variants"]["build"], sources])


def archives_by_build(plan: dict, archives: list[Path]) -> dict[str, Path]:
    supplied = {sha256(path.read_bytes()).hexdigest(): path for path in archives}
    builds = plan["variants"]["build"]
    if set(supplied) != {build["archive_sha256"] for build in builds.values()}:
        raise ValueError("Supply the pinned archive for every build and no others")
    return {name: supplied[build["archive_sha256"]] for name, build in builds.items()}


def validate_controls(plan: dict, key: str, record: dict) -> dict:
    from runner.fork_control import require_control

    try:
        if (
            record["control_key"] != key
            or record["plan_id"] != plan["plan_id"]
            or record["trials"] != len(plan["trials"])
        ):
            raise ValueError("Stale replay")
        if plan["suite"]["track"] == "A" and record["checks"] != check_fixtures(plan):
            raise ValueError("Missing or inconsistent verifier controls")
        verify_replay(plan, record["signatures"])
        for name, build in plan["variants"]["build"].items():
            history = record["history"][name]
            if (
                history["host"] != plan["host"]
                or history["archive_sha256"] != build["archive_sha256"]
            ):
                raise ValueError("Missing fork qualification evidence")
            for mode in ("fork", "cold", "empty"):
                require_control(mode, history["controls"][mode])
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError(
            "Run study.replay for this exact plan and archives before live inference"
        ) from error
    return record


def read_controls(plan: dict, key: str, path: Path) -> dict:
    record = json.loads(path.read_text()) if path.is_file() else {}
    return validate_controls(plan, key, record)


def require_controls(plan: dict, archive: Path, root: Path) -> None:
    key = control_key(plan, archive)
    if (
        plan["suite"]["track"] == "A"
        and plan["design"] == "single"
        and plan["suite"]["id"] in {"smoke", "delegation"}
        and all(
            not (p["edits"] or p["tools"]) for p in plan["variants"]["prompt"].values()
        )
    ):
        check_fixtures(plan)
        return
    path = root / "controls" / key / "passed.json"
    read_controls(plan, key, path)
    if plan["suite"]["track"] == "A" and plan["suite"]["id"] == "development":
        if plan["design"] == "single":
            require_current_pilot(plan)
            return
        calibration = freeze_plan(ROOT / "experiments/calibration.yaml")
        if (
            plan["design"] == "paired"
            and len(plan["variants"]["build"]) == 1
            and len(plan["variants"]["config"]) == 1
            and plan["plan_id"] != calibration.get("pilot_plan_id")
        ):
            raise ValueError("Comparison differs from the frozen pilot")
        for field in (
            "suite",
            "model",
            "sampling",
            "host",
            "permission_mode",
            "pricing",
            "transport",
            "resources",
            "thinking",
            "timeouts",
        ):
            if plan[field] != calibration[field]:
                raise ValueError(f"Incompatible calibration {field}")
        for axis, name in plan["baseline"].items():
            reference = calibration["trials"][0][axis]
            if plan["variants"][axis][name] != calibration["variants"][axis][reference]:
                raise ValueError(f"Incompatible calibration {axis}")
        calibration_key = replay_key(calibration)
        read_controls(
            calibration,
            calibration_key,
            root / "controls" / calibration_key / "passed.json",
        )
        result = read_calibration(calibration, root / "calibration")
        if any(task["status"] != "ready" for task in result.values()):
            raise ValueError(f"Baseline calibration blocks pilot: {result}")
