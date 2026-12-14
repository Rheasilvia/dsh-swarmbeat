import json
import os
from dataclasses import dataclass
from functools import cache
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib


TASKS = Path(__file__).resolve().parents[3] / "fixtures" / "harbor" / "tasks" / "dev"


def grade(task, variant):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        sandbox = root / "app"
        shutil.copytree(task / "environment/workspace", sandbox)
        if variant != "nop":
            shutil.copytree(task / "solution", sandbox, dirs_exist_ok=True)
        if variant == "missing":
            shutil.copytree(task / "missing", sandbox, dirs_exist_ok=True)
        output = root / "verifier"
        output.mkdir()
        subprocess.run(
            ["sh", str(task / "tests/test.sh")],
            cwd=sandbox,
            env={
                "PATH": os.environ["PATH"],
                "GRADE_DIR": str(output),
                "HOME": str(root),
            },
            timeout=10,
            check=True,
        )
        return int((output / "reward.txt").read_text()), json.loads(
            (output / "checks.json").read_text()
        )


@dataclass(frozen=True)
class Verifier:
    critical: str
    checks: frozenset[str]
    early_rejections: frozenset[str]

    def matches(self, results: dict) -> bool:
        return results.keys() == self.checks or any(
            results == {reason: False} for reason in self.early_rejections
        )


@cache
def selfcheck(path: Path, digest: str) -> Verifier:
    oracle, checks = grade(path, "oracle")
    missing, partial = grade(path, "missing")
    incorrect = [key for key, passed in partial.items() if not passed]
    if (
        oracle != 1
        or not checks
        or not all(checks.values())
        or grade(path, "nop")[0] != 0
        or missing != 0
        or len(incorrect) != 1
        or partial.keys() != checks.keys()
    ):
        raise ValueError(f"Verifier self-check failed for {path.name} ({digest})")
    early = {"regular_files"}
    metadata = tomllib.loads((path / "task.toml").read_text()).get("metadata", {})
    if metadata.get("forbidden_paths"):
        early.add("forbidden_paths")
    return Verifier(incorrect[0], frozenset(checks), frozenset(early))


def verifier(task):
    from runner.plan import fixture_digest

    path = TASKS.parent / task["split"] / task["category"] / task["id"]
    if fixture_digest(path) != task["sha256"]:
        raise ValueError("Unexpected local fixture digest")
    return selfcheck(path, task["sha256"])


def check_fixtures(plan):
    return {task["id"]: verifier(task).critical for task in plan["suite"]["tasks"]}
