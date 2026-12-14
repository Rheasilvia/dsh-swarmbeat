from runner.history import fixture_history
from runner.stage import FIXTURES
from study.selfcheck import check_fixtures


def test_two_host_smoke_qualifies_the_same_pinned_fork_task():
    from scripts.smoke import plans

    hosts = plans()
    assert [p["host"] for p in hosts] == ["0.2.2-rc.5", "0.3.0-rc.1"]
    assert sum(p["timeouts"]["trial_seconds"] for p in hosts) <= 300
    for plan in hosts:
        assert plan["model"] == "deepseek-flash" and not plan["thinking"]
        assert plan["suite"]["verifier"] == "separate"
        assert plan["budget"]["total_usd"] <= 1
        assert [trial["prompt"] for trial in plan["trials"]] == ["shipped", "handoff"]
        assert plan["variants"]["config"] == {"one": {"maxLiveWorkers": 1}}
        assert check_fixtures(plan) == {"fork-smoke": "retries"}
        fixture = FIXTURES / "tasks/dev/delegation/fork-smoke"
        history = fixture_history(fixture)
        assert history["phase"] == "pre" and history["marker"] in history["prompt"]
        assert history["marker"] not in (fixture / "instruction.md").read_text()
    assert len({p["plan_id"] for p in hosts + plans(thinking=True)}) == 4


def test_release_scan_only_allows_shipped_plugin_files(tmp_path):
    import io
    import tarfile

    import pytest

    from scripts.smoke import check_release

    archive = tmp_path / "bundle.tgz"
    for extra in (
        None,
        "tests/runner.py",
        "experiments/smoke.yaml",
        "lib/reports.js.map",
        "locale/variants.json",
        "fixtures/smoke/answer.json",
    ):
        with tarfile.open(archive, "w:gz") as bundle:
            for name in ("lib/index.js", "package.json", extra):
                if name:
                    item = tarfile.TarInfo("package/" + name)
                    item.size = 2
                    bundle.addfile(item, io.BytesIO(b"{}"))
        if extra is None:
            check_release(archive)
        else:
            with pytest.raises(ValueError, match="release"):
                check_release(archive)


def test_cli_skips_docker_unless_explicitly_requested(tmp_path):
    import os
    import subprocess
    import sys

    base = [sys.executable, "-m", "scripts.smoke", "--archive", tmp_path / "absent"]
    for flags, expected in [
        ([], "No live smoke requested"),
        (["--prepare", "--ledger", tmp_path / "usage"], "absent"),
    ]:
        run = subprocess.run(
            base + flags,
            capture_output=True,
            text=True,
            env={"PATH": os.environ["PATH"]},
        )
        assert expected in run.stdout + run.stderr
        assert run.returncode == (2 if flags else 0)
        assert not list(tmp_path.iterdir())
