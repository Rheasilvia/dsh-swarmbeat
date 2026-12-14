import json
from collections import defaultdict
from hashlib import sha256
from pathlib import Path

from runner.billing import attempt_mode
from runner.plan import fingerprint, freeze_plan
from runner.stage import ROOT

from .assessment import assess
from .screen import readiness


def calibration_summary(plan: dict, folder: Path) -> dict:
    values = defaultdict(list)
    seen = set()
    for index, row in enumerate(plan["trials"]):
        path = folder / str(index) / "attempt.json"
        trial = json.loads(path.read_text()) if path.is_file() else {}
        identifier = trial.get("trial_id")
        valid = (
            identifier
            and identifier not in seen
            and trial.get("key") == row["key"]
            and attempt_mode(trial) == "live"
            and trial.get("usage")
            and trial.get("spend_usd") is not None
            and trial.get("verifier") == plan["suite"]["verifier"]
        )
        values[row["task"]].append(assess(trial)["task_accepted"] if valid else None)
        seen.add(identifier)
    statuses = readiness(values, values)
    return {
        task: {
            "status": status,
            "accepted": values[task].count(True),
            "valid": len(values[task]) - values[task].count(None),
        }
        for task, status in statuses.items()
    }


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
    sources = {
        path.relative_to(ROOT).as_posix(): sha256(path.read_bytes()).hexdigest()
        for area in ("runner", "dsh", "study")
        for path in sorted((ROOT / area).rglob("*"))
        if path.is_file()
        and "__pycache__" not in path.parts
        and path.name not in {"report.py", "__main__.py"}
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
        from .selfcheck import check_fixtures

        check_fixtures(plan)
        return
    path = root / "controls" / key / "passed.json"
    read_controls(plan, key, path)
    if (
        plan["suite"]["track"] == "A"
        and plan["suite"]["id"] == "development"
        and plan["design"] != "single"
    ):
        calibration = freeze_plan(ROOT / "experiments/calibration.yaml")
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
        result = calibration_summary(calibration, root / "calibration")
        if any(task["status"] != "ready" for task in result.values()):
            raise ValueError(f"Baseline calibration blocks pilot: {result}")
