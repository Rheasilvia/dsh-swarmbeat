import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


TASKS = Path(__file__).resolve().parents[3] / 'fixtures' / 'harbor' / 'tasks' / 'dev'


def grade(task, variant):
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        sandbox = root / 'app'
        shutil.copytree(task / 'environment/workspace', sandbox)
        if variant != 'nop':
            shutil.copytree(task / 'solution', sandbox, dirs_exist_ok=True)
        if variant == 'missing':
            shutil.copytree(task / 'missing', sandbox, dirs_exist_ok=True)
        output = root / 'verifier'
        output.mkdir()
        subprocess.run(
            ['sh', str(task / 'tests/test.sh')],
            cwd=sandbox,
            env={'PATH': os.environ['PATH'], 'GRADE_DIR': str(output), 'HOME': str(root)},
            timeout=10,
            check=True,
        )
        return int((output / 'reward.txt').read_text()), json.loads((output / 'checks.json').read_text())


def check_fixtures(plan):
    from runner.plan import fixture_digest

    receipts = {}
    for task in plan["suite"]["tasks"]:
        path = TASKS.parent / task["split"] / task["category"] / task["id"]
        if fixture_digest(path) != task["sha256"]:
            raise ValueError("Unexpected local fixture digest")
        oracle, checks = grade(path, "oracle")
        missing, partial = grade(path, "missing")
        incorrect = [key for key, passed in partial.items() if not passed]
        if (
            oracle != 1 or not checks or not all(checks.values())
            or grade(path, "nop")[0] != 0 or missing != 0
            or len(incorrect) != 1 or partial.keys() != checks.keys()
        ):
            raise ValueError(f"Verifier self-check failed for {task['id']}")
        receipts[task["id"]] = incorrect[0]
    return receipts
