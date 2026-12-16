from runner.history import fixture_history
from runner.stage import FIXTURES
from study.selfcheck import check_fixtures


def test_two_host_smoke_qualifies_the_same_pinned_fork_task():
    from scripts.smoke import plans

    hosts = plans()
    assert [p["host"] for p in hosts] == ["0.2.2-rc.5", "0.3.0-rc.2"]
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


def test_usage_audit_reconciles_streams_and_detects_missed_cache_charges(tmp_path):
    import asyncio

    import pytest
    from test_live import CHAT, controller, stream

    from scripts.smoke_checks import reconcile

    async def simulate():
        provider, dsh = controller(tmp_path, lambda _: stream())
        async with dsh:
            reply = await dsh.post("/v1/chat/completions", json=CHAT)
            message = reply.json()["choices"][0]["message"]
            followup = [
                message,
                {"role": "tool", "tool_call_id": "call_1", "content": "{}"},
            ]
            await dsh.post("/v1/chat/completions", json={**CHAT, "messages": followup})
        return provider

    provider = asyncio.run(simulate())
    attempt = dict(
        usage=provider.usage,
        spend_usd=provider.spend_usd,
        reserved_usd=provider.reserved_usd,
        calls=2,
    )
    values = provider.plan, attempt, provider.requests
    assert reconcile(*values) == 36720
    for fault in (
        {"nano_usd": 18000},
        {"prompt_cache_hit_tokens": 0},
        {"total_tokens": 106},
    ):
        bad = {**attempt, "usage": [provider.usage[0] | fault, provider.usage[1]]}
        with pytest.raises(ValueError):
            reconcile(provider.plan, bad, provider.requests)
    with pytest.raises(ValueError):
        reconcile(provider.plan, {**attempt, "spend_usd": 0}, provider.requests)
    with pytest.raises(ValueError):
        reconcile(provider.plan, attempt, provider.requests[1:])
    del provider.requests[1]["messages"][0]["reasoning_content"]
    with pytest.raises(ValueError, match="reasoning"):
        reconcile(*values)


def test_ordinary_acceptance_does_not_prove_worker_completion():
    import pytest

    from scripts.smoke_checks import check_outcome

    ordinary = dict(
        receipt={"members": ["coordinator"], "activeWorkers": []},
        valid=True,
        driver_exit="stalled_without_done",
        reward=1,
        verifier="separate",
        checks={"file": True, "retries": True},
    )
    assert check_outcome("smoke", ordinary)["task_accepted"]
    with pytest.raises(ValueError, match="delegation"):
        check_outcome("delegation", ordinary)
    delegated = {
        **ordinary,
        "driver_exit": "finished",
        "receipt": {
            "members": ["coordinator", "editor"],
            "activeWorkers": ["editor"],
            "workers": [{"name": "editor", "role": "worker"}],
            "telemetry": {"coordinator_file_edits": 0},
        },
    }
    assert check_outcome("delegation", delegated)["delegated"]
    for bad in (
        {"valid": False},
        {"reward": 0},
        {"verifier": "shared"},
        {"driver_exit": "stalled_without_done"},
    ):
        with pytest.raises(ValueError):
            check_outcome("fork-smoke", delegated | bad)


def test_a_passing_file_cannot_replace_measured_worker_and_fork_evidence():
    import json

    import pytest

    from scripts.smoke_checks import check_fork

    def use(name, args):
        return [
            {
                "role": "assistant",
                "tool_calls": [
                    {
                        "id": name,
                        "function": {"name": name, "arguments": json.dumps(args)},
                    }
                ],
            },
            {"role": "tool", "tool_call_id": name, "content": '{"ok":true}'},
        ]

    prior = "Private decision COBALT-647."
    root = use("swarm", {"action": "add", "name": "reviewer", "fork": "coordinator"})
    worker = [
        {"role": "user", "content": prior},
        {"role": "user", "content": "<fork_notice>"},
        *use("write", {"file_path": "/app/answer.json"}),
        *use("post_message", {"text": "@coordinator [done]"}),
    ]
    requests = [{"messages": root}, {"messages": worker}]
    child = dict(
        name="reviewer",
        role="worker",
        fork_of="coordinator",
        seeded=True,
        inheritedEventCount=17,
        sourcePrefixSize=17,
        samePrefix=True,
    )
    receipt = {"workers": [child], "maxLiveWorkers": 1, "activeWorkers": ["reviewer"]}
    wording = [
        {"index": 0, "member": "coordinator"},
        {"index": 1, "member": "reviewer"},
    ]
    trial = {"receipt": receipt, "wording": wording}
    check_fork(trial, requests, prior)
    for fault in ({"samePrefix": False}, {"seeded": False}, {"fork_of": None}):
        with pytest.raises(ValueError):
            check_fork(
                trial | {"receipt": receipt | {"workers": [child | fault]}},
                requests,
                prior,
            )
    for bad in (worker[1:], worker[:-2], worker[:2] + worker[4:]):
        with pytest.raises(ValueError):
            check_fork(trial, [requests[0], {"messages": bad}], prior)


def test_artifact_scan_checks_nested_logs_and_binary_ledger_without_echo(tmp_path):
    import pytest

    from scripts.smoke_checks import check_artifacts

    folder = tmp_path / "job"
    folder.mkdir()
    ledger = tmp_path / "usage.sqlite"
    ledger.write_bytes(b"\x00session")
    key = "test-only-credential"
    for name in ("plan.json", "driver.yml", "raw/agent/trial.log", "report.json"):
        path = folder / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(key.encode())
        with pytest.raises(ValueError, match="credential") as error:
            check_artifacts(key, folder, ledger)
        assert key not in str(error.value)
        path.write_text("ephemeral-token")
    check_artifacts(key, folder, ledger)
    ledger.write_bytes(b"\x00" + key.encode())
    with pytest.raises(ValueError, match="credential"):
        check_artifacts(key, folder, ledger)


def test_live_roles_and_tool_schemas_must_match_qualified_replay():
    import pytest

    from scripts.smoke_checks import check_delivery

    coordinator = dict(
        role="coordinator",
        sha256="edited",
        source_sha256="original",
        tools_sha256="schemas",
        provider_only=["swarm"],
    )
    worker = {**coordinator, "role": "worker", "sha256": "worker-edit"}
    replay = [coordinator, worker]
    check_delivery([coordinator, coordinator, worker], replay)
    for bad in (
        {"sha256": "original"},
        {"tools_sha256": "mutated"},
        {"provider_only": []},
    ):
        with pytest.raises(ValueError, match="delivery"):
            check_delivery([coordinator, worker | bad], replay)
    with pytest.raises(ValueError, match="delivery"):
        check_delivery([coordinator], replay)


def test_live_checks_require_key_and_shared_ceiling_before_container_or_archive(
    tmp_path,
):
    import os
    import subprocess
    import sys

    run = [
        sys.executable,
        "-m",
        "scripts.smoke",
        "--live",
        "--archive",
        tmp_path / "absent",
        "--output",
        tmp_path / "output",
        "--ledger",
        tmp_path / "ledger",
    ]
    for key, amount, expected in [
        ("", "0.95", "Missing DeepSeek controller credential"),
        ("  ", "0.95", "Missing DeepSeek controller credential"),
        ("test-only", "1.01", "at most"),
        ("test-only", "nan", "at most"),
        ("test-only", "0.95", "absent"),
    ]:
        result = subprocess.run(
            run + ["--max-usd", amount],
            capture_output=True,
            text=True,
            env={"PATH": os.environ["PATH"], "DEEPSEEK_API_KEY": key},
        )
        assert result.returncode == 2
        assert expected in result.stderr
        assert "test-only" not in result.stderr
        assert not list(tmp_path.iterdir())


def test_targeted_retry_keeps_the_same_host_plan_and_controls():
    from scripts.smoke import plans

    for expected in plans():
        assert plans(host=expected["host"]) == [expected]


def test_provider_must_never_receive_private_driver_configuration():
    import pytest

    from scripts.smoke_checks import check_isolation

    check_isolation(
        [{"messages": [{"role": "tool", "content": "Updated answer.json"}]}]
    )
    for secret in ("cat /tmp/driver.yml", "installedHost", "DEEPSEEK_API_KEY"):
        with pytest.raises(ValueError, match="driver"):
            check_isolation([{"messages": [{"role": "tool", "content": secret}]}])


def test_capacity_check_requires_same_plan_and_honors_rejection():
    import pytest

    from scripts.smoke import check_capacity

    trial = {
        "key": "first",
        "valid": True,
        "finished": True,
        "reward": 1,
        "receipt": {
            "maxLiveWorkers": 1,
            "members": ["coordinator", "reviewer"],
            "quotaRejected": True,
        },
    }
    check_capacity(trial, "first")
    with pytest.raises(ValueError):
        check_capacity(trial, "second")
    trial["receipt"]["quotaRejected"] = False
    with pytest.raises(ValueError):
        check_capacity(trial, "first")
