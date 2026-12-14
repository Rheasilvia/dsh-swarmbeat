# Local Harbor evaluation

This workspace tests a packed SwarmBeat build on DSH `0.2.2-rc.5` and `0.3.0-rc.1`. Use Docker with a Linux engine, the repository Node and pnpm versions, and uv with Python 3.12. The Python dependencies are pinned in [uv.lock](uv.lock). Initial image builds need registry access. Each agent runs in a disposable Docker task with DSH Full Access, a new profile and an allowlist for the local capture proxy. Keep personal profiles, checkouts and API keys outside the task.

## Prepare a candidate

From the repo root, build and inspect the tarball. Use a fresh run directory for each experiment. The package lock in [corrected.yaml](variants/builds/corrected.yaml) refers to one tested archive. For a different build, record the revision and SHA-256 in a new build variant and select it in the manifest. Archive identity includes documentation and source maps.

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
uv run --locked python -m runner plan experiments/pilot.yaml --output "$RUN/plan.json"
```

Check the resolved task, host, model, budget and digest before launching. A launcher patch contains synthetic history and the temporary proxy token. The driver removes it before creating any session. If it cannot remove the file, the run fails. The controller also rejects captured tool results containing the launcher configuration. The historical `experiments/smoke.yaml` and `HARBOR_TEST_ARCHIVE` tests select the older control build in `candidate.yaml`. Use `qualified-smoke.yaml` and `HARBOR_CORRECTED_ARCHIVE` for the corrected build. Docker tests skip without the corresponding paths.

## Verify offline

```sh
uv run --locked python -m runner trial experiments/qualified-smoke.yaml \
  --archive "$TGZ" --output "$RUN/scripted"
uv run --locked python -m study.replay experiments/calibration.yaml \
  --archive "$TGZ" --output "$RUN/study" --jobs 2
uv run --locked python -m study.replay experiments/pilot.yaml \
  --archive "$TGZ" --output "$RUN/study" --jobs 2
```

The scripted smoke writes a known answer. On the development tasks the same script deliberately writes the wrong file and announces completion. All six independent verifiers must reject it. The replay also tests reference solutions, empty workspaces and single omissions. Separate fork controls compare the entire ended source prefix, a private marker, the reported source and the notice. Cold children inherit zero events. A first-turn request without history must fail before creation.

The pilot contains 18 pairs with alternating order. A matched replay compares normalized provider requests within each block. Repeat `--archive` once per distinct build when replaying or scheduling a multi-build manifest. The general `runner report` command includes prompt-by-build acceptance interactions for complete factorial cells. Scripted and paid attempts must be reported separately. History setup uses scripted DSH events only. A waiting or killed member already present at setup does not count as work delegated during measurement. Each policy uses its own rendered instructions from session startup. The two inputs can share host text before the first approved change. Report provider cache usage instead of assuming complete cache separation. Keep raw requests, logs, receipts and ledgers private under `.scratch/harbor/`. The controller rejects an unqualified scheduling plan if the host, archive, inputs or measuring code change.

## Qualify the explicit fork smoke

The release check allows only packaged plugin files. Preparation runs scripted controls on both DSH pins, replays approved wording and tool changes, and tests that a second worker cannot enter a full one-worker roster.

```sh
uv run --locked python -m scripts.smoke --archive "$TGZ" --check-release
uv run --locked python -m scripts.smoke --prepare --archive "$TGZ" --ledger "$RUN/smoke.sqlite"
```

## Run paid trials

Supply `DEEPSEEK_API_KEY` in the controller environment. The following commands send synthetic task content to DeepSeek and incur charges. Pass the same SQLite ledger for all attempts that share a cap. Incomplete usage retains the reservation and makes cost unavailable. The ledger charges at the pinned peak rate for conservative budgeting. Invoice prices can differ.

```sh
uv run --locked python -m scripts.smoke --live --archive "$TGZ" \
  --ledger "$RUN/smoke.sqlite" --max-usd 1 --output "$RUN/live-fork"
uv run --locked python -m runner trial experiments/delegation.yaml --live \
  --archive "$TGZ" --output "$RUN/delegation" --ledger "$RUN/smoke.sqlite" --max-usd 1
uv run --locked python -m runner report experiments/delegation.yaml \
  "$RUN/delegation" --output "$RUN/smoke-report.json"
uv run --locked python -m study.schedule experiments/calibration.yaml --live \
  --archive "$TGZ" --output "$RUN/study" --jobs 2 --max-usd 15
```

The fork smoke checks each host's inherited event prefix, marker, actual worker action, report, closure, tool schemas, model usage and grading. For one host pass `--host` with its exact pin to both smoke commands. For thinking mode pass `--thinking` at both preparation and live execution. Keep the ledger for all retries and give each paid attempt a fresh directory.

Read `study/calibration/difficulty.json` before proceeding. Each task needs at least two valid observations with both a success and a failure. Missing evidence, a ceiling or a floor blocks paid policy comparison. Revise the task, update the fixture digest and use a fresh output directory to requalify changed inputs. Changing directories creates a new ledger, so account for earlier spend when setting its cap.

```sh
uv run --locked python -m study.schedule experiments/pilot.yaml --live \
  --archive "$TGZ" --output "$RUN/study" --jobs 2 --max-usd 15
uv run --locked python -m study.report experiments/pilot.yaml \
  "$RUN"/study/pilot/[0-9]* --output "$RUN/paired.json"
```

Compare acceptance, participation and exit separately. A valid `stalled_without_done` can receive a passing reward. A correct direct solution counts for ordinary tasks. The delegation smoke also requires a measured worker and checks normal completion. Tool-based edit counts omit writes performed through shell commands. A screening result alone cannot authorize production changes. Follow [the adoption gates](../../../docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md).

## External tasks

Track B requires a trusted, locally cached Harbor task under `.scratch/harbor/hub/<dataset@version>/<task-id>/`. Pin the task tree digest, immutable base image digest and original verifier mode in a separate suite. Set the task's `environment.docker_image` to the corresponding repository. Run `study.replay` on the external suite before invoking `runner trial --index N --live` with its matching archive. Keep the budget ledger in the replay output directory. The runner builds a Docker overlay, records the installed host and running image digests, and retains the task's original workspace and verifier. Keep shared and separate verifier reports apart. The synthetic overlay test exercises the integration. External dataset selection and held-out acceptance remain separate experiments.
