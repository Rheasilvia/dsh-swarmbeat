from pathlib import Path
import pytest

from runner.plan import freeze_plan
from study.schedule import blocks, validate_output


def test_paired_screening_never_parallelizes_the_two_halves_of_a_pair():
    plan = freeze_plan(Path("experiments/pilot.yaml"))
    groups = blocks(plan)
    assert len(groups) == 18
    assert [i for group in groups for i in group] == list(range(36))
    for first, second in groups:
        assert plan["trials"][first]["block"] == plan["trials"][second]["block"]
    assert len(blocks(freeze_plan(Path("experiments/calibration.yaml")))) == 12


def test_live_schedule_refuses_to_reuse_output_or_launch_without_credentials(
    tmp_path, monkeypatch
):
    plan = freeze_plan(Path("experiments/calibration.yaml"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    with pytest.raises(ValueError, match="credential"):
        validate_output(plan, tmp_path)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    folder = tmp_path / "calibration"
    folder.mkdir()
    with pytest.raises(ValueError, match="existing"):
        validate_output(plan, tmp_path)


def test_factorial_development_blocks_can_run_with_both_pinned_builds(
    tmp_path, monkeypatch
):
    from hashlib import sha256
    from study.qualification import archives_by_build

    plan = freeze_plan(Path("experiments/pilot.yaml"))
    plan["design"] = "factorial"
    plan["variants"]["build"] = {}
    archives = {}
    for name in ("corrected", "second"):
        path = tmp_path / name
        path.write_bytes(name.encode())
        plan["variants"]["build"][name] = {
            "archive_sha256": sha256(path.read_bytes()).hexdigest()
        }
        archives[name] = path
    plan["trials"] = [
        {**row, "build": build} for build in archives for row in plan["trials"][:2]
    ]
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    assert validate_output(plan, tmp_path) == tmp_path / "pilot"
    assert blocks(plan) == [[0, 1, 2, 3]]
    assert archives_by_build(plan, list(reversed(archives.values()))) == archives
    plan["suite"]["track"] = "B"
    with pytest.raises(ValueError, match="development"):
        validate_output(plan, tmp_path)
