import json
import os
import shutil
from copy import deepcopy
from hashlib import sha256
from pathlib import Path

import pytest
import yaml

from runner.plan import freeze_plan
from runner.trial import run_trial
from runner.wording import replay_signature, tool_descriptions, validate_wording

ROOT = Path(__file__).resolve().parents[1]


def test_scripted_wording_replay(tmp_path: Path):
    if "HARBOR_TEST_ARCHIVE" not in os.environ:
        pytest.skip("Set HARBOR_TEST_ARCHIVE to replay both pinned hosts in Docker")
    archive = Path(os.environ["HARBOR_TEST_ARCHIVE"])
    for folder in ("experiments", "suites", "variants"):
        shutil.copytree(ROOT / folder, tmp_path / folder)
    manifest = tmp_path / "experiments/smoke.yaml"
    settings = yaml.safe_load(manifest.read_text())
    settings["design"] = "paired"
    settings["baseline"] = dict(prompt="shipped", config="standard", build="candidate")
    settings["matrix"]["prompt"] = ["shipped", "handoff"]
    settings["transport"] = "assembly+provider"
    settings["timeouts"] = {"trial_seconds": 40, "grace_seconds": 2}
    observed = {}
    for host in ("0.2.2-rc.5", "0.3.0-rc.1"):
        manifest.write_text(yaml.safe_dump({**settings, "host": host}))
        plan = freeze_plan(manifest)
        signatures = {}
        observed[host] = {}
        for index, row in enumerate(plan["trials"]):
            arm = row["prompt"]
            output = tmp_path / host / arm
            result = run_trial(plan, index, archive, output)
            assert result["valid"], result["errors"]
            calls = result["wording"]
            assert {call["member"] for call in calls} == {"coordinator", "reviewer"}
            capture = json.loads((output / "capture.json").read_text())
            assert len(calls) == sum(bool(request.get("tools")) for request in capture)
            signatures[arm] = replay_signature(
                result["receipt"], capture, plan["variants"]["prompt"][arm]
            )
            declarations = {}
            for call in calls:
                tools = [
                    tool
                    for tool in capture[call["index"]]["tools"]
                    if tool["function"]["name"]
                    in {"swarm", "read_board", "post_message", "swarm_wait"}
                ]
                declarations.setdefault(call["member"], []).append(
                    (call["sha256"], tools)
                )
            observed[host][arm] = declarations
        assert signatures["shipped"] == signatures["handoff"]
    assert observed["0.2.2-rc.5"] == observed["0.3.0-rc.1"]


def test_tool_adapter_only_changes_the_declared_top_level_description():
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


def test_preflight_rejects_wrong_role_and_provider_edits():
    section = "Root guidance"
    sha = sha256(section.encode()).hexdigest()
    receipt = {
        "wording": [
            {
                "role": "coordinator",
                "member": "coordinator",
                "tools": ["swarm"],
                "position": 0,
                "source_sha256": sha,
                "sha256": sha,
                "system_sha256": sha,
                "count": len(section),
                "offset": 0,
            }
        ]
    }
    request = {
        "tools": [{"function": {"name": "swarm", "description": "Manage"}}],
        "messages": [{"role": "system", "content": section}],
    }
    wrong_member = deepcopy(receipt)
    wrong_member["wording"][0]["member"] = "reviewer"
    with pytest.raises(ValueError, match="member"):
        validate_wording(wrong_member, [request], {})
    edit = {"before": "Root", "after": "Changed"}
    with pytest.raises(ValueError, match="protocol"):
        validate_wording(
            receipt, [request], {"edits": [dict(edit, role="coordinator")]}
        )
    with pytest.raises(ValueError, match="tool description"):
        validate_wording(receipt, [request], {"tools": [dict(edit, name="swarm")]})


def test_scripted_comparison_rejects_unaligned_tool_schemas_and_inactive_roles():
    def replay(text, prompt):
        request = {
            "tools": [
                {
                    "function": {
                        "name": "swarm",
                        "description": "Manage",
                        "parameters": {},
                    }
                }
            ],
            "messages": [
                {"role": "system", "content": text},
                {"role": "user", "content": "I quote Root here."},
            ],
        }
        sha = sha256(text.encode()).hexdigest()
        receipt = {
            "wording": [
                {
                    "role": "coordinator",
                    "member": "coordinator",
                    "tools": ["swarm"],
                    "position": 0,
                    "source_sha256": sha256(b"Root guidance").hexdigest(),
                    "sha256": sha,
                    "system_sha256": sha,
                    "count": len(text),
                    "offset": 0,
                }
            ]
        }
        return receipt, [request], prompt

    control = replay("Root guidance", {})
    edit = {"role": "coordinator", "before": "Root", "after": "New"}
    treatment = replay("New guidance", {"edits": [edit]})
    assert replay_signature(*control) == replay_signature(*treatment)
    changed = deepcopy(treatment)
    changed[1][0]["tools"][0]["function"]["parameters"]["extra"] = True
    assert replay_signature(*control) != replay_signature(*changed)
    with pytest.raises(ValueError, match="unobserved"):
        replay_signature(
            *replay("Root guidance", {"edits": [dict(edit, role="worker")]})
        )
