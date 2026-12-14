import asyncio
import json
import os
import subprocess
import tomllib
from pathlib import Path

import pytest

from runner.plan import fixture_digest, freeze_plan
from runner.provider import ScriptedProvider
from runner.stage import ROOT, FIXTURES, stage
from runner.trial import rollout


def external_trial(
    hub, source="swarmbeat-probe-base:snapshot", digest="sha256:" + "1" * 64
):
    plan = freeze_plan(ROOT / "experiments/smoke.yaml")
    fixture = hub / "example@1.0" / "external"
    (fixture / "tests").mkdir(parents=True)
    (fixture / "instruction.md").write_text("Write answer.json")
    (fixture / "tests/test.sh").write_text(
        "set -eu\ntest -f /app/unchanged\ntest -s /app/answer.json\necho 1 > /logs/verifier/reward.txt\n"
    )
    (fixture / "task.toml").write_text(
        'schema_version = "1.4"\n'
        f'[environment]\ndocker_image = "{source}"\n'
        '[verifier]\nenvironment_mode = "shared"\ntimeout_sec = 123\n'
    )
    task = {
        "id": fixture.name,
        "sha256": fixture_digest(fixture),
        "base_image_digest": digest,
    }
    plan["suite"] = {
        "id": "locked",
        "track": "B",
        "dataset": fixture.parent.name,
        "tasks": [task],
        "verifier": "shared",
    }
    row = plan["trials"][0]
    row.update(task=task["id"], task_sha256=task["sha256"])
    return plan, row, fixture


def test_rejects_changed_hub_fixture_before_build(tmp_path):
    plan, row, fixture = external_trial(tmp_path)
    (fixture / "tests/test.sh").write_text("exit 0")
    with pytest.raises(ValueError, match="Task digest"):
        stage(plan, row, tmp_path / "unused", tmp_path / "stage", hub=tmp_path)


@pytest.mark.parametrize("change", ["verifier", "digest", "source"])
def test_rejects_inconsistent_mode_or_image_before_build(tmp_path, change):
    source = "swarmbeat-probe-base:snapshot"
    if change == "digest":
        source += "@sha256:" + "2" * 64
    if change == "source":
        source = "invalid base"
    plan, row, _ = external_trial(tmp_path, source=source)
    if change == "verifier":
        plan["suite"]["verifier"] = "separate"
    with pytest.raises(ValueError, match="verifier|base image"):
        stage(plan, row, tmp_path / "unused", tmp_path / "stage", hub=tmp_path)


@pytest.mark.skipif(
    not os.environ.get("HARBOR_TEST_ARCHIVE"),
    reason="Requires Docker and the pinned smoke archive",
)
def test_cached_overlay_preserves_the_original_workspace_and_verifier(tmp_path):
    archive = Path(os.environ["HARBOR_TEST_ARCHIVE"])
    source = "swarmbeat-probe-base:snapshot"
    digest = subprocess.check_output(
        ["docker", "build", "--provenance=false", "--quiet", "-t", source, "-"],
        input="FROM node:24.24.0-bookworm-slim\nWORKDIR /app\nRUN echo original > unchanged && rm /usr/local/bin/node\n",
        text=True,
    ).strip()
    plan, row, fixture = external_trial(tmp_path, digest=digest)
    images = []
    for name in ("first", "second"):
        destination = tmp_path / name
        driver = stage(plan, row, archive, destination, hub=tmp_path)
        config = tomllib.loads((destination / "task.toml").read_text())
        assert fixture_digest(fixture) == row["task_sha256"]
        assert fixture_digest(destination / "tests") == fixture_digest(
            fixture / "tests"
        )
        assert config["verifier"] == {"environment_mode": "shared", "timeout_sec": 123}
        image = config["environment"]["docker_image"]
        images.append(
            subprocess.check_output(
                ["docker", "image", "inspect", "-f", "{{.Id}}", image]
            )
        )
    assert images[0] == images[1]
    subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            image,
            "sh",
            "-ec",
            'test "$(ls -A /app)" = unchanged; test "$(cat /app/unchanged)" = original; '
            'test "$(node -v)" = v24.24.0; test "$(dsh --version)" = 0.3.0-rc.1; '
            "test -e /opt/probe/driver.ts; test ! -e /tests/test.sh; "
            'test -f "$DSH_HOME/profiles/custom/node_modules/dsh-swarmbeat/lib/index.js"',
        ],
        check=True,
    )

    with ScriptedProvider(
        FIXTURES / "providers/smoke.json", "Write answer.json"
    ) as provider:
        outcome = asyncio.run(rollout(plan, driver, destination, tmp_path, provider))
    assert outcome.ok and outcome.reward == 1 and not provider.errors
    raw = json.loads(
        (tmp_path / "raw" / outcome.trial_name / "result.json").read_text()
    )
    assert raw["verifier_environment_mode"] == "shared"


def test_overlay_cache_separates_each_runtime_input():
    from runner.overlay import overlay_tag

    key = ("sha256:" + "1" * 64, "0.3.0-rc.1", "2" * 64)
    image = overlay_tag(*key)
    assert overlay_tag(*key) == image
    assert (
        len(
            {
                image,
                overlay_tag("sha256:" + "3" * 64, key[1], key[2]),
                overlay_tag(key[0], "0.2.2-rc.5", key[2]),
                overlay_tag(key[0], key[1], "4" * 64),
            }
        )
        == 4
    )


def test_hub_task_cannot_import_controller_environment(tmp_path):
    plan, row, fixture = external_trial(tmp_path)
    with (fixture / "task.toml").open("a") as metadata:
        metadata.write('[environment.env]\nUNSAFE = "${PRIVATE_SETTING}"\n')
    row["task_sha256"] = plan["suite"]["tasks"][0]["sha256"] = fixture_digest(fixture)
    with pytest.raises(ValueError, match="controller environment"):
        stage(plan, row, tmp_path / "unused", tmp_path / "stage", hub=tmp_path)
