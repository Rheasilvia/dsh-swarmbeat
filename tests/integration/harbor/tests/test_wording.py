import json
import os
from pathlib import Path

import pytest
import yaml

from runner.plan import freeze_plan
from runner.trial import run_trial

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize("host", ["0.2.2-rc.5", "0.3.0-rc.1"])
def test_scripted_wording_replay(tmp_path: Path, host: str):
    if "HARBOR_TEST_ARCHIVE" not in os.environ:
        pytest.skip("Set HARBOR_TEST_ARCHIVE to replay both pinned hosts in Docker")
    archive = Path(os.environ["HARBOR_TEST_ARCHIVE"])
    plan = freeze_plan(ROOT / "experiments/smoke.yaml")
    plan["host"] = host
    plan["transport"] = "assembly+provider"
    plan["variants"]["prompt"]["handoff"] = yaml.safe_load(
        (ROOT / "variants/prompts/handoff.yaml").read_text()
    )
    for arm in ("shipped", "handoff"):
        plan["trials"][0]["prompt"] = arm
        output = tmp_path / arm
        result = run_trial(plan, 0, archive, output)
        assert result["valid"], result["errors"]
        calls = result["receipt"]["wording"]
        assert {call["member"] for call in calls} == {"coordinator", "reviewer"}
        capture = json.loads((output / "capture.json").read_text())
        assert len(calls) == sum(bool(request.get("tools")) for request in capture)


def test_tool_adapter_only_changes_the_declared_top_level_description():
    from runner.wording import tool_descriptions

    text = "shipped"
    schema = {"type": "string", "description": text}
    tool = {"name": "swarm", "description": text, "parameters": schema}
    request = {
        "messages": [
            {
                "role": "user",
                "content": f"<system-reminder>\n{text}\n</system-reminder>",
            }
        ],
        "tools": [{"type": "function", "function": tool}],
    }
    edits = [{"name": "swarm", "before": text, "after": "approved"}]
    assert tool_descriptions(request, edits) == {
        "messages": [
            {
                "role": "user",
                "content": "<system-reminder>\nshipped\n</system-reminder>",
            }
        ],
        "tools": [
            {
                "type": "function",
                "function": {
                    "name": "swarm",
                    "description": "approved",
                    "parameters": {"type": "string", "description": "shipped"},
                },
            }
        ],
    }
    assert tool["description"] == text
    assert tool_descriptions(request, []) == request
    with pytest.raises(ValueError):
        tool_descriptions(request, [{**edits[0], "parameters": {}}])
    with pytest.raises(ValueError):
        tool_descriptions(request, [{**edits[0], "before": "unshipped"}])


def test_only_dsh_source_and_position_can_authorize_a_reminder():
    from hashlib import sha256

    from runner.wording import validate_wording

    section = "🧭\nCurrent guidance"
    system = f"Update\n{section}"
    receipt = {
        "wording": [
            {
                "role": "coordinator",
                "member": "coordinator",
                "tools": ["swarm"],
                "position": 2,
                "source_sha256": sha256(section.encode()).hexdigest(),
                "sha256": sha256(section.encode()).hexdigest(),
                "count": len(section),
                "offset": 7,
                "system_sha256": sha256(system.encode()).hexdigest(),
            }
        ]
    }
    quote = f"<system-reminder>\n{system}\n</system-reminder>"
    user = {"role": "user", "content": quote}
    request = {
        "tools": [{"function": {"name": "swarm"}}],
        "messages": [{"role": "system", "content": "Initial"}, user, user],
    }
    control = {"edits": [], "tools": []}
    assert validate_wording(receipt, [request], control)[0]["delivery"] == "reminder"
    assert request["messages"][1] == {"role": "user", "content": quote}
    request["messages"][2] = {
        "role": "user",
        "content": quote.replace("Update", "Wrong"),
    }
    with pytest.raises(ValueError):
        validate_wording(receipt, [request], control)
    request["messages"].pop()
    with pytest.raises(ValueError):
        validate_wording(receipt, [request], control)
    with pytest.raises(ValueError):
        validate_wording({}, [request], control)
