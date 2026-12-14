import pytest

from runner.evidence import validate_evidence


@pytest.fixture
def receipt():
    return {
        "exit": "finished",
        "finished": True,
        "commandRuns": 1,
        "commandResults": 1,
        "deliveries": 1,
        "maxLiveWorkers": 2,
        "installedHost": "e" * 64,
        "members": ["coordinator", "reviewer"],
        "permissions": {
            "preset": "danger-full-access",
            "sandbox": "danger-full-access",
            "approval": "never",
            "members": ["coordinator", "reviewer"],
        },
    }


def errors(receipt, exception=None):
    raw = {
        "agent_info": {"version": "0.3.0-rc.1"},
        "exception_info": exception,
        "verifier_environment_mode": "separate",
        "verifier_result": {"rewards": {"reward": 1}},
    }
    config = {"installedHost": "e" * 64, "maxLiveWorkers": 2}
    return validate_evidence(
        raw, receipt, config, "0.3.0-rc.1", "separate", {"reviewer"}
    )


@pytest.mark.parametrize(
    "missing",
    ["permissions", "commandRuns", "commandResults", "deliveries", "installedHost"],
)
def test_passing_verifier_does_not_excuse_incomplete_evidence(receipt, missing):
    assert errors(receipt) == []
    del receipt[missing]
    assert errors(receipt)


@pytest.mark.parametrize(
    "change",
    [
        {"approval": "ask"},
        {"preset": "workspace-write"},
        {"sandbox": "workspace-write"},
        {"members": ["coordinator"]},
        {"members": ["coordinator", "coordinator"]},
    ],
)
def test_verified_members_must_cover_each_observed_session(receipt, change):
    receipt["permissions"].update(change)
    assert errors(receipt)


def test_rollback_cannot_hide_a_missing_child(receipt):
    receipt["members"] = ["coordinator"]
    receipt["permissions"]["members"] = ["coordinator"]
    assert errors(receipt)


def test_harbor_exception_invalidates_a_positive_verifier_reward(receipt):
    assert errors(receipt, {"exception_type": "NonZeroAgentExitCodeError"})


@pytest.mark.parametrize(
    "change",
    [
        {"maxLiveWorkers": 1},
        {"installedHost": "d" * 64},
        {"commandRuns": 0},
        {"deliveries": 2},
        {"exit": "stalled_without_done", "finished": True},
        {"exit": "finished", "finished": False},
        {"exit": "timeout", "finished": False},
    ],
)
def test_wrong_overlay_activation_and_completion_cannot_pass(receipt, change):
    receipt.update(change)
    assert errors(receipt)
