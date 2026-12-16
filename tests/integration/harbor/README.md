# Local Harbor evaluation

Use the [Harbor evaluation skill](../../../.agents/skills/harbor-evaluation/SKILL.md) for task design and screening decisions. This workspace tests a packed SwarmBeat build on DSH `0.2.2-rc.5` and `0.3.0-rc.2` (with legacy `0.3.0-rc.1` still accepted for archived evidence). Use the repository Node and pnpm versions and uv with Python 3.12. Docker trials need a Linux engine and initial registry access.

## Prepare a candidate

From the repo root, build and inspect the tarball or use the exact archive pinned in [corrected.yaml](variants/builds/corrected.yaml). For a different build, record its revision and SHA-256 in a new build variant and select it in all relevant manifests. Archive identity includes documentation and source maps.

```sh
pnpm install --frozen-lockfile
pnpm run build
ROOT="$PWD"
mkdir -p "$ROOT/.scratch/harbor/archives"
PACK=$(mktemp -d)
pnpm pack --pack-destination "$PACK"
TGZ=$(find "$PACK" -name '*.tgz' -type f)
SHA=$(shasum -a 256 "$TGZ" | cut -d' ' -f1)
mkdir -p "$ROOT/.scratch/harbor/archives/$SHA"
cp "$TGZ" "$ROOT/.scratch/harbor/archives/$SHA/"
RUN=$(mktemp -d "$ROOT/.scratch/harbor/run.XXXXXXXX")
cd tests/integration/harbor
export LITELLM_LOCAL_MODEL_COST_MAP=True HARBOR_TELEMETRY=0
uv sync --locked
uv run --locked python -m pytest -q
uv run --locked python -m runner plan experiments/calibration.yaml --output "$RUN/calibration.json"
uv run --locked python -m runner plan experiments/pilot.yaml --output "$RUN/pilot.json"
```

The two [Track A development](suites/development.yaml) plans use `protocol-calibration-285mb`, `standard`, DSH `0.3.0-rc.2` and `deepseek-flash` with thinking off, temperature 1.0, `top_p` 1 and 8192 output tokens. Verify all pins before sampling. Freeze `shipped` and [handoff](variants/prompts/handoff.yaml) together. Only the declared role instructions and tool descriptions may differ between arms.

## Check local inputs

`runner plan` reads the declared hashes without inspecting the tarball or task directories. Before Docker replay, compare the actual files with both plans. [archives_by_build](study/qualification.py) checks the archive SHA-256. [check_fixtures](study/selfcheck.py) verifies each task digest and returns the missed check ID for each single-omission control.

```sh
uv run --locked python - "$TGZ" "$RUN/calibration.json" "$RUN/pilot.json" <<'PY'
import json, sys
from hashlib import sha256
from pathlib import Path
from runner.plan import fixture_digest
from runner.stage import FIXTURES
from study.qualification import archives_by_build
from study.selfcheck import check_fixtures

archive, *plans = map(Path, sys.argv[1:])
print(archive.name, sha256(archive.read_bytes()).hexdigest())
for path in plans:
    plan = json.loads(path.read_text())
    archives_by_build(plan, [archive])
    for task in plan["suite"]["tasks"]:
        root = FIXTURES / "tasks" / task["split"] / task["category"] / task["id"]
        print(root.name, fixture_digest(root))
    print(path.name, check_fixtures(plan))
PY
```

Stop on any mismatch. After an intentional input change, update the relevant lock and regenerate both plans before repeating this check.

## Verify offline

The tests above skip Docker unless `HARBOR_TEST_ARCHIVE` (historical `candidate`) or `HARBOR_CORRECTED_ARCHIVE` is set. The following controls use Docker and scripted replies. Require DSH Full Access for the coordinator and every child only in disposable tasks with new profiles and a local proxy allowlist. Keep personal profiles, checkouts and secrets out. The launcher removes its temporary proxy token and history file before session creation. Exposure of launcher configuration in tool results invalidates a trial.

```sh
uv run --locked python -m runner trial experiments/qualified-smoke.yaml \
  --archive "$TGZ" --output "$RUN/scripted"
uv run --locked python -m study.replay experiments/calibration.yaml \
  --archive "$TGZ" --output "$RUN/study" --jobs 2
uv run --locked python -m study.replay experiments/pilot.yaml \
  --archive "$TGZ" --output "$RUN/study" --jobs 2
```

The scripted smoke writes a known answer. On development tasks it deliberately writes the wrong file and announces completion. All six separate verifiers must reject it. Replay checks the reference solution (1), unchanged workspace (0) and single omitted constraint (0, naming the miss). Fork controls compare the ended source prefix, private marker, reported source and notice. Cold children inherit zero events. A first-turn fork without history must fail before creation.

Check matching workspaces, board facts, ended turns and member states. Seed history deterministically with zero live calls. Apply the variant at `/beat` activation for prior turns and from startup for existing swarms. Replay compares normalized provider requests within each block. Both arms may share host text before the first edit. Measure cache hits from provider usage.

## Qualify the explicit fork smoke

The release check inspects package contents. Preparation runs scripted controls on both DSH pins, replays wording and tool changes, and tests that a second worker cannot enter a full one-worker roster.

```sh
uv run --locked python -m scripts.smoke --archive "$TGZ" --check-release
uv run --locked python -m scripts.smoke --prepare --archive "$TGZ" --ledger "$RUN/smoke.sqlite"
```

## Run paid trials

Every `--live` command sends synthetic task content to DeepSeek and incurs charges. Use paid inference only when the user authorizes it. Honor the manifest cap and any lower user limit. Supply `DEEPSEEK_API_KEY` only in the controller environment. Keep requests, logs, receipts and ledgers private under `.scratch/harbor/`.

### Check live delivery

The smoke probes share a USD 1 ledger. Reuse it for retries with new attempt directories. For one host pass `--host` with its exact pin to both fork preparation and live execution. Match `--thinking` across both if enabled.

```sh
uv run --locked python -m scripts.smoke --live --archive "$TGZ" \
  --ledger "$RUN/smoke.sqlite" --max-usd 1 --output "$RUN/live-fork"
uv run --locked python -m runner trial experiments/delegation.yaml --live \
  --archive "$TGZ" --output "$RUN/delegation" --ledger "$RUN/smoke.sqlite" --max-usd 1
uv run --locked python -m runner report experiments/delegation.yaml \
  "$RUN/delegation" --output "$RUN/smoke-report.json"
```

Confirm inherited history, variant delivery, tool schemas, real usage, cost and independent grading in the fork smoke. For explicit delegation require measured worker activity, normal completion and no coordinator file edits. Exclude workers present only during setup. Tool edit counters miss shell writes.

### Calibrate the baseline

Calibration and pilot share `$RUN/study/usage.sqlite`. Set `STUDY_CAP_USD` to the authorized ceiling for this ledger, at most USD 15. Deduct charges and outstanding reservations from other ledgers covered by the same authorization, including earlier fixture versions. Keep the same ceiling across both commands. The ledger uses pinned peak rates and retains reservations on missing usage. Both development manifests set a 10-minute (600 s) deadline per trial, a 15 s idle grace period and a USD 1 trial cap. The runner default remains 300 s.

```sh
uv run --locked python -m study.schedule experiments/calibration.yaml --live \
  --archive "$TGZ" --output "$RUN/study" --jobs 2 --max-usd "${STUDY_CAP_USD:?set the authorized ledger cap}"
cat "$RUN/study/calibration/difficulty.json"
```

The 48 planned slots are an upper bound. Keep up to `--jobs` trials running, with one active `shipped` attempt per task and at most eight attempts per task. When a slot opens, start the next eligible trial in frozen order without waiting for slower tasks. Stop each at the first valid pass and valid failure. A verified paid timeout consumes a slot and counts under both `invalid` and `timeouts`. It contributes neither a pass nor a failure. Report `accepted / valid`, valid failures, timeouts and unstarted slots per task.

Require all six statuses to be `ready`. After eight attempts, fewer than two valid results leave a task incomplete. Otherwise, passing every valid trial means a ceiling and failing every valid trial means a floor. Once the controller detects corrupt evidence, a provider error or a budget abort, it starts no new attempts and waits for running attempts to finish. It verifies the full calibration ledger before reporting completion. Only interrupted calibration can resume. Append `--resume` to the same command for a contiguous per-task prefix with matching plan, replay key, attempts and ledger.

Calibration binds the entire pilot plan, including the `handoff` wording, even on resume. For a changed task, compute its digest with `runner.plan.fixture_digest` and update the suite lock. After any pilot plan change, freeze both plans again, replay and recalibrate in a fresh study directory. Preserve earlier spending. The pilot rechecks both controls, the frozen inputs, raw results and ledger against the paid calibration evidence. Changes to the measurement code can invalidate earlier controls.

### Screen the candidate

Run three repetitions per task with alternating order (18 pairs, 36 planned trials). Each pair runs sequentially even with parallel jobs.

```sh
uv run --locked python -m study.schedule experiments/pilot.yaml --live \
  --archive "$TGZ" --output "$RUN/study" --jobs 2 --max-usd "${STUDY_CAP_USD:?use the same ledger cap}"
uv run --locked python -m study.report experiments/pilot.yaml \
  "$RUN"/study/pilot/[0-9]* --output "$RUN/paired.json"
```

Score file acceptance independently of delegation (including direct answers on historical baselines). A valid `stalled_without_done` can pass and a `finished` trial can fail. Report measured forks, cold starts, reuse, polling, park guards and edits separately. Show both, baseline-only, candidate-only, neither and incomplete pairs per task. Retain missed check IDs, invalid trials and unstarted cases. Compare median time to acceptance and all-attempt spend per acceptance at comparable quality. Cost per acceptance is unavailable with missing usage or zero acceptances.

Independently recheck new critical misses under identical conditions. A repeat while the baseline passes blocks adoption. Keep scripted and paid evidence, hosts, models, tracks and verifier modes separate. Even a positive screening result requires [held-out and source verification](../../../docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md).

## Other experiments

Repeat `--archive` once per distinct build when replaying or scheduling a multi-build manifest. Use `runner report` for prompt-by-build acceptance interactions on complete factorial cells.

Track B requires a trusted, locally cached Harbor task under `.scratch/harbor/hub/<dataset@version>/<task-id>/`. Pin the task tree digest, immutable base image digest and original verifier mode in a separate suite. Set the task's `environment.docker_image` to the corresponding repository. Run `study.replay` on the external suite before invoking `runner trial --index N --live` with its matching archive. Keep the budget ledger in the replay output directory. The runner builds a Docker overlay, records the installed host and running image digests, and retains the task's original workspace and verifier.
