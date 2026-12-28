import io
import json
import tarfile
import tomllib
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from run import HOSTS, arguments, stage
from validation import prepare


class ValidationTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.plugin = self.root / "plugin.tgz"
        with tarfile.open(self.plugin, "w:gz") as bundle:
            bundle.addfile(tarfile.TarInfo("package/lib/index.js"), io.BytesIO())
        self.flags = ["--host", HOSTS[1], "--plugin", str(self.plugin),
                      "--out", str(self.root), "--validation", "fix-git"]

    def test_held_out_never_uses_scripted_answers_or_unpinned_paths(self):
        args = arguments(self.flags + ["--live", "--max-usd", "0.50"])
        self.assertEqual(args.validation, "fix-git")
        for flags in (self.flags + ["--scripted"],
                      self.flags[:-1] + ["../quotas", "--live", "--max-usd", "0.50"]):
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                arguments(flags)

    def test_rejects_a_changed_or_out_of_tree_verifier_before_writing(self):
        dest = self.root / "fix-git"
        for path, reason in (("fix-git/tests/test.sh", "checksum mismatch"),
                             ("fix-git/tests/../solution/solve.sh", "Invalid verifier path")):
            listing = json.dumps([{"type": "file", "path": path}]).encode()
            with self.subTest(path=path), patch("validation.download", side_effect=lambda url: (
                listing if "?recursive" in url else b"changed"
            )), self.assertRaisesRegex(ValueError, reason):
                prepare("fix-git", dest)
            self.assertFalse(dest.exists())

    def test_shared_validation_preserves_task_cwd_inputs_and_verifier(self):
        args = arguments(self.flags + ["--live", "--max-usd", "0.50"])
        original = b"original verifier"
        image = "example/fix-git@sha256:" + "a" * 64
        task = self.root / "fix-git"
        def fixture(name, path):
            self.assertEqual(name, "fix-git")
            (path / "tests").mkdir(parents=True)
            (path / "instruction.md").write_text("original")
            (path / "tests/test.sh").write_bytes(original)
            (path / "task.toml").write_text(
                'version="1.0"\n[environment]\ndocker_image="upstream:tag"\n'
                '[agent]\ntimeout_sec=900\n[verifier]\ntimeout_sec=600\n'
            )
            return image
        with patch("validation.prepare", side_effect=fixture):
            stage(task, args)
        cfg = tomllib.loads((task / "task.toml").read_text())
        self.assertNotIn("docker_image", cfg["environment"])
        self.assertEqual(cfg["agent"]["timeout_sec"], 900)
        self.assertEqual(cfg["agent"]["allowed_hosts"], ["host.docker.internal"])
        self.assertEqual(cfg["verifier"]["environment_mode"], "shared")
        self.assertEqual((task / "instruction.md").read_text(), "original")
        self.assertEqual((task / "tests/test.sh").read_bytes(), original)
        self.assertFalse((task / "environment/workspace").exists())
        self.assertFalse((task / "solution").exists())
        recipe = (task / "environment/Dockerfile").read_text().split("FROM " + image)
        self.assertEqual(len(recipe), 2)
        self.assertNotIn("WORKDIR", recipe[-1])
        self.assertNotIn("git init", recipe[-1])
