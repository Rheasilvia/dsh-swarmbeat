import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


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


class DevelopmentSuites(unittest.TestCase):
    def test_hidden_checks(self):
        for category, name, constraint in [
            ('independent', 'ledger', 'refunds'),
            ('multi-turn', 'retry', 'retained_header'),
            ('investigation', 'drift', 'audit_rule'),
            ('handoff', 'migration', 'legacy_key'),
            ('verification', 'review', 'product_unchanged'),
            ('follow-up', 'aliases', 'escaped_separator'),
        ]:
            with self.subTest(task=name):
                task = TASKS / category / name
                self.assertTrue((task / 'instruction.md').is_file(), name)
                score, checks = grade(task, 'oracle')
                self.assertEqual(score, 1, checks)
                self.assertTrue(all(checks.values()), checks)
                self.assertEqual(grade(task, 'nop')[0], 0)
                score, checks = grade(task, 'missing')
                self.assertEqual(score, 0)
                self.assertEqual([key for key, ok in checks.items() if not ok], [constraint])

    def test_delegation_and_unconstrained_smoke_have_the_same_verifier(self):
        base = TASKS / 'independent/smoke'
        explicit = TASKS / 'delegation/smoke'
        self.assertNotEqual((base/'instruction.md').read_text(), (explicit/'instruction.md').read_text())
        for path in ['environment/workspace/answer.json', 'tests/test.sh', 'solution/answer.json', 'missing/answer.json']:
            self.assertEqual((base/path).read_bytes(), (explicit/path).read_bytes())
        self.assertEqual([grade(explicit, mode)[0] for mode in ['oracle', 'nop', 'missing']], [1, 0, 0])
