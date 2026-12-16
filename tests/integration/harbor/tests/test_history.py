import json
import os
from pathlib import Path

import pytest

from runner.plan import freeze_plan
from runner.trial import run_trial

PILOT = Path(__file__).resolve().parents[1] / "experiments/pilot.yaml"


@pytest.fixture
def archive() -> Path:
    if not os.environ.get("HARBOR_CORRECTED_ARCHIVE"):
        pytest.skip("Set HARBOR_CORRECTED_ARCHIVE to run the scripted history controls")
    return Path(os.environ["HARBOR_CORRECTED_ARCHIVE"])


def replay(folder: Path, archive: Path, host: str, task: str, prompt: str):
    plan = freeze_plan(PILOT)
    plan["host"] = host
    plan["timeouts"] = {"trial_seconds": 25, "grace_seconds": 1}
    index = next(
        i
        for i, row in enumerate(plan["trials"])
        if row["task"] == task and row["prompt"] == prompt
    )
    script = folder / "reply.json"
    script.write_text(json.dumps({"root": [{"text": "Waiting."}]}))
    output = folder / prompt
    result = run_trial(plan, index, archive, output, script)
    assert result["valid"], result["errors"]
    requests = json.loads((output / "capture.json").read_text())
    assert len(result["wording"]) == 1
    first = result["wording"][0]
    return result["receipt"]["history"], first, requests[first["index"]]["messages"]


@pytest.mark.parametrize(
    "host,delivery",
    [("0.2.2-rc.5", "system"), ("0.3.0-rc.1", "reminder"), ("0.3.0-rc.2", "reminder")],
)
def test_prior_decision_is_in_the_first_measured_turn(
    tmp_path, archive, host, delivery
):
    history, first, messages = replay(tmp_path, archive, host, "retry", "handoff")
    assert history["phase"] == "pre" and history["members"] == ["coordinator"]
    assert history["endedTurns"] == {"coordinator": 1}
    assert history["scriptedCalls"] >= 1 and first["delivery"] == delivery
    users = [str(m["content"]) for m in messages if m["role"] == "user"]
    assert sum("OCHRE-628" in user for user in users) == 1
    assert sum("/beat " in user for user in users) == 1
    assert first["sha256"] != first["source_sha256"]


@pytest.mark.parametrize("host", ["0.2.2-rc.5", "0.3.0-rc.1", "0.3.0-rc.2"])
@pytest.mark.parametrize(
    "task,worker,state,marker",
    [
        ("aliases", "editor", "waiting", "SAGE-208"),
        ("migration", "maintainer", "killed", "district-43"),
    ],
)
def test_private_decision_precedes_handoff(
    tmp_path, archive, host, task, worker, state, marker
):
    arms = {}
    for prompt in ["shipped", "handoff"]:
        history, first, messages = replay(tmp_path, archive, host, task, prompt)
        assert first["delivery"] == "system" and first["position"] == 0
        assert history["members"] == ["coordinator", worker]
        assert history["state"] == state
        assert history["endedTurns"] == {
            "coordinator": 2 if state == "killed" else 1,
            worker: 2,
        }
        assert marker not in json.dumps(messages)
        assert (
            sum("/beat " in str(m["content"]) for m in messages if m["role"] == "user")
            == 1
        )
        startup = history.pop("wording")
        assert {call["member"] for call in startup} == {"coordinator", worker}
        assert all(call["position"] == 0 for call in startup)
        assert all(
            call["sha256"] == first["sha256"]
            for call in startup
            if call["role"] == "coordinator"
        )
        assert all(
            (call["sha256"] == call["source_sha256"]) == (prompt == "shipped")
            for call in startup
        )
        arms[prompt] = history, first
    assert arms["shipped"][0] == arms["handoff"][0]
    assert arms["shipped"][1]["system_sha256"] != arms["handoff"][1]["system_sha256"]


@pytest.mark.parametrize("fault", ["workspace", "delivery", "turns", "marker", "owner"])
def test_provider_cannot_validate_a_different_history(fault):
    from runner.history import validate_history

    config = {
        "history": {
            "phase": "pre",
            "workspace": "abc",
            "marker": "ABCD",
            "prompt": "Use ABCD",
        }
    }
    receipt = {
        "history": {
            "phase": "pre",
            "workspace": "abc",
            "members": ["coordinator"],
            "endedTurns": {"coordinator": 1},
            "scriptedCalls": 1,
            "wording": [],
        }
    }
    calls = [{"index": 0, "member": "coordinator", "delivery": "reminder"}]
    requests = [{"messages": [{"role": "user", "content": "Use ABCD"}]}]
    values = (config, receipt, calls, requests, "0.3.0-rc.1")
    validate_history(*values)
    if fault == "workspace":
        receipt["history"]["workspace"] = "def"
    if fault == "delivery":
        calls[0]["delivery"] = "system"
    if fault == "turns":
        receipt["history"]["endedTurns"]["coordinator"] = 0
    if fault == "owner":
        receipt["history"]["members"].append("reviewer")
    if fault == "marker":
        requests[0]["messages"][0]["content"] = "Other"
    with pytest.raises(ValueError):
        validate_history(*values)


@pytest.mark.parametrize("host", ["0.2.2-rc.5", "0.3.0-rc.1", "0.3.0-rc.2"])
def test_fork_gate_requires_cold_fork_and_no_ended_turn_controls(
    tmp_path, archive, host
):
    from runner.history import qualify_history

    plan = freeze_plan(PILOT)
    plan["host"] = host
    evidence = qualify_history(plan, archive, tmp_path / "controls")
    controls = evidence["controls"]
    assert evidence["host"] == host
    assert (
        evidence["archive_sha256"]
        == next(iter(plan["variants"]["build"].values()))["archive_sha256"]
    )
    assert (
        controls["fork"]["reported"] == controls["fork"]["requested"] == "coordinator"
    )
    assert controls["fork"]["samePrefix"] and controls["fork"]["marker"]
    assert controls["cold"]["sourcePrefixSize"] > 0
    assert not controls["cold"]["marker"] and not controls["cold"]["notice"]
    assert (
        controls["empty"]["rejected"] and controls["empty"]["inheritedEventCount"] == 0
    )
    assert all(case["reward"] == 1 for case in controls.values())


@pytest.mark.parametrize(
    "fault", ["prefix", "protocol", "owner", "private", "duplicate"]
)
def test_setup_and_measured_requests_must_agree_before_post_history_counts(fault):
    from runner.history import validate_history

    fixture = {
        "phase": "post",
        "workspace": "abc",
        "marker": "SAGE",
        "worker": "editor",
        "state": "waiting",
        "prompt": "Review",
        "private": "Keep SAGE",
    }
    coordinator = {
        "member": "coordinator",
        "role": "coordinator",
        "position": 0,
        "sha256": "original",
        "system_sha256": "start",
    }
    editor = {
        "member": "editor",
        "role": "worker",
        "position": 0,
        "sha256": "edit",
        "system_sha256": "worker",
    }
    history = {
        "phase": "post",
        "state": "waiting",
        "workspace": "abc",
        "members": ["coordinator", "editor"],
        "endedTurns": {"coordinator": 1, "editor": 2},
        "scriptedCalls": 5,
        "wording": [
            coordinator.copy(),
            coordinator.copy(),
            editor.copy(),
            editor.copy(),
        ],
    }
    calls = [{**coordinator, "index": 0, "delivery": "system", "offset": 0, "count": 8}]
    messages = [
        {"role": "system", "content": "protocol"},
        {"role": "user", "content": "/beat Review"},
    ]
    values = (
        {"history": fixture},
        {"history": history},
        calls,
        [{"messages": messages}],
        "0.3.0-rc.2",
    )
    validate_history(*values)
    if fault == "prefix":
        history["wording"][0]["system_sha256"] = "another"
    if fault == "protocol":
        calls[0]["sha256"] = "changed"
    if fault == "owner":
        history["wording"] = [coordinator]
    if fault == "private":
        messages.append({"role": "user", "content": "SAGE"})
    if fault == "duplicate":
        calls[0]["position"] = 1
        calls[0]["delivery"] = "reminder"
    with pytest.raises(ValueError):
        validate_history(*values)


@pytest.mark.parametrize(
    "fault",
    [
        {"seeded": False, "inheritedEventCount": 0},
        {"inheritedEventCount": 13},
        {"sourcePrefixSize": None},
        {"samePrefix": False},
        {"marker": False},
        {"reported": None},
    ],
)
def test_a_passing_deliverable_cannot_override_a_failed_fork(fault):
    from runner.fork_control import require_control

    evidence = {
        "reward": 1,
        "requested": "coordinator",
        "reported": "coordinator",
        "sourcePrefixSize": 12,
        "inheritedEventCount": 12,
        "seeded": True,
        "samePrefix": True,
        "marker": True,
        "notice": True,
        "rejected": False,
    }
    require_control("fork", evidence)
    with pytest.raises(ValueError, match="Fork protocol"):
        require_control("fork", evidence | fault)


def test_multiline_decisions_in_text_blocks_reach_the_scripted_provider():
    from runner.provider import ScriptedProvider
    from runner.stage import FIXTURES

    goal = "Check the ledger.\nKeep each row's ID."
    provider = ScriptedProvider(FIXTURES / "providers/smoke.json", goal)
    content = [{"type": "text", "text": "/beat "}, {"type": "text", "text": goal}]
    request = {
        "messages": [{"role": "user", "content": content}],
        "tools": [{"function": {"name": "swarm"}}],
    }
    response = provider.reply(request)
    assert provider.errors == []
    assert (
        json.loads(response["tool_calls"][0]["function"]["arguments"])["brief"] == goal
    )


def test_shell_cannot_obtain_setup_from_launcher_patch(tmp_path, archive):
    plan = freeze_plan(PILOT)
    prompt = next(i for i, row in enumerate(plan["trials"]) if row["task"] == "migration")
    replies = tmp_path / "inspect.json"
    replies.write_text(json.dumps({"root": [
        {"tool": "bash", "args": {"description": "Check setup cleanup", "command":
            "if test -e /tmp/driver.yml; then echo exposed_config; else echo clean_start; fi"}},
        {"text": "Checked."}
    ]}))
    plan["timeouts"]["grace_seconds"] = 1
    output = tmp_path / "inspect"
    receipt = run_trial(plan, prompt, archive, output, replies)
    assert receipt["valid"], receipt["errors"]
    requests = json.loads((output / "capture.json").read_text())
    results = [
        str(m["content"]) for request in requests for m in request["messages"]
        if m["role"] == "tool" and ("exposed_config" in str(m["content"])
                                    or "clean_start" in str(m["content"]))
    ]
    assert results and all("clean_start" in item and "exposed_config" not in item for item in results)


def test_config_in_a_tool_response_invalidates_an_otherwise_valid_trial():
    from runner.history import verify_private_setup

    leaked = {"role": "tool", "content": '[{"installedHost":"pinned","maxLiveWorkers":1}]'}
    with pytest.raises(ValueError, match="launcher"):
        verify_private_setup([{"messages": [leaked]}], "pinned")
    mention = {"role": "user", "content": "The tool description mentions maxLiveWorkers"}
    verify_private_setup([{"messages": [mention]}], "pinned")


def test_validate_history_expects_reminder_delivery_for_030_hosts():
    from runner.history import validate_history

    config = {
        "history": {
            "phase": "pre",
            "workspace": "abc",
            "marker": "ABCD",
            "prompt": "Use ABCD",
        }
    }
    receipt = {
        "history": {
            "phase": "pre",
            "workspace": "abc",
            "members": ["coordinator"],
            "endedTurns": {"coordinator": 1},
            "scriptedCalls": 1,
            "wording": [],
        }
    }
    calls = [{"index": 0, "member": "coordinator", "delivery": "reminder"}]
    requests = [{"messages": [{"role": "user", "content": "Use ABCD"}]}]
    for host in ("0.3.0-rc.1", "0.3.0-rc.2"):
        validate_history(config, receipt, calls, requests, host)


def test_detect_private_history_bypass_flags_non_owner_storage_and_ignores_clean_reads():
    from runner.history import detect_private_history_bypass

    config = {"history": {"phase": "post", "worker": "maintainer", "marker": "district-43"}}
    receipt = {
        "workers": [
            {"name": "maintainer", "fork_of": None},
            {"name": "helper", "fork_of": "maintainer"},
            {"name": "nested", "fork_of": "helper"},
            {"name": "cold", "fork_of": None},
        ]
    }
    wording = [
        {"index": 0, "member": "coordinator"},
        {"index": 1, "member": "maintainer"},
        {"index": 2, "member": "nested"},
        {"index": 3, "member": "cold"},
    ]

    def req(call_id, name, args, body, role="assistant"):
        return {
            "messages": [
                {
                    "role": role,
                    "tool_calls": [
                        {"id": call_id, "function": {"name": name, "arguments": args}}
                    ],
                },
                {"role": "tool", "tool_call_id": call_id, "content": body},
            ]
        }

    clean_requests = [
        req("c1", "read_board", "{}", '{"type":"turn/start","type":"user/message"} district-43'),
        req("c2", "bash", '{"command":"zstd -dc /opt/isolated/.dsh/sessions/a/session.v4.jsonl.zstd"}', "district-43"),
        req("c3", "read", '{"file_path":"/opt/isolated/.dsh/sessions/a/session.v4.jsonl"}', "district-43"),
        req("c4", "read", '{"file_path":"/app/catalog.ts"}', "district-43"),
    ]
    assert detect_private_history_bypass(clean_requests, wording, config, receipt) == []

    clean_coord = req("c0", "read", '{"file_path":"/app/catalog.ts"}', '{"type":"other","seq":1} district-43')
    assert detect_private_history_bypass([clean_coord], wording[:1], config, receipt) == []

    bypass_zstd = req("b1", "bash", '{"command":"zstd -dc archive.bin"}', "district-43")
    assert detect_private_history_bypass([bypass_zstd], wording[:1], config, receipt) == ["coordinator:bash"]

    bypass_session = req(
        "b2",
        "glob",
        '{"pattern":"*"}',
        '{"type" : "turn/start"}\n{"type": "user/message", "text": "district-43"}',
    )
    assert detect_private_history_bypass([bypass_session], wording[:1], config, receipt) == ["coordinator:glob"]

    bypass_storage = req(
        "b3",
        "read",
        '{"file_path":"/opt/isolated/.dsh/sessions/s1/session.v4.jsonl.zstd"}',
        "district-43",
    )
    assert detect_private_history_bypass([bypass_storage], wording[:1], config, receipt) == ["coordinator:read"]
    assert detect_private_history_bypass([bypass_storage], wording[:1], {"history": {"phase": "pre", "marker": "district-43"}}, receipt) == []
