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


def test_live_schedule_refuses_to_reuse_output_or_launch_without_credentials(tmp_path, monkeypatch):
    plan = freeze_plan(Path("experiments/calibration.yaml"))
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    with pytest.raises(ValueError, match="credential"):
        validate_output(plan, tmp_path)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "dummy")
    folder = tmp_path / "calibration"
    folder.mkdir()
    with pytest.raises(ValueError, match="existing"):
        validate_output(plan, tmp_path)
