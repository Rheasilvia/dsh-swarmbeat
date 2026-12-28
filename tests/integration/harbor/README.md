# Harbor regression

Run `pnpm run test:harbor` from the repository root after installing the locked dependencies. The test command uses Node, Git and a POSIX shell. It needs no provider key, Docker, Python, network or historical log directory.

Use `pnpm run test:harbor:offline` for the full offline suite, including the controller. It runs the Node tests, then runs Python 3.12 through uv in offline mode. The tests inject provider responses locally and use temporary workspaces. They do not read `.scratch` or start containers.

Populate the uv cache once on a connected machine. Check SwarmBeat runs the same controller tests for code changes with the two direct dependencies in `requirements-offline.txt`.

```sh
uv run --python 3.12 --with-requirements tests/integration/harbor/runner/requirements-offline.txt python -V
pnpm run test:harbor:offline
```

The scope is one regression and a separate validation set. [ADR-0018](../../../docs/adr/0018-harbor-evaluation-architecture-and-adoption-gates.md) records the retirement of the previous statistical harness. Keep release comparisons, raw sessions and user profiles out of this suite.

## Read the three results separately

- **Delivery.** A fresh checkout receives only the binary Git patch. The verifier checks scope, the four input digests, the exact list of mismatches, the candidate and the defect class. All five must pass for reward 1. A valid wrong answer scores 0. Missing transfer or verification is an environment failure.
- **Independent review.** Match the current submission, criteria, assignment version and assigned Verifier. The author and Verifier must have distinct sessions. The Verifier must have verified confinement, a read-only sandbox and no elevated permission preset throughout the trial. The scripted Verifier must receive the result of its own file read before accepting. The scorer checks the answer separately.
- **Closure.** Match a single `swarm_finished` event to a unique Coordinator post after the last reopen. Its sequence cannot exceed the board head at finish. The post must start with `[done]` after optional JavaScript whitespace, have an empty route and contain no mentions. The controller uses Node and tsx for leading whitespace and the repository's mention parser for `@` text.

A verified open board or outstanding review yields `false`. Zero independent tasks yields a count of zero and `accepted: null`. Conflicting review evidence makes the review result and counts unknown. A missing route or stale finish makes `closed` unknown. Read `errors` alongside these fields. A missing or invalid terminal receipt cannot certify either dimension. The delivery score remains available when its own evidence is valid.

The tracked patches and [event slices](../../fixtures/harbor/prefixes.ts) come from `55-quotas-r7` at `c312f41`. The orchestrator tests exercise the relevant transitions on the current implementation with disposable workspaces. They explicitly set a scripted Verifier's confinement. The container trials check the actual DSH permissions. The historical quota of two seats accommodates one Worker and one Verifier. Monitor mode tests use a third seat.

| Historical case | Reward | Independent approvals | Finish post |
| --------------- | ------ | --------------------- | ----------- |
| 01              | 1      | N/A                   | #8          |
| 02              | 1      | N/A                   | #7          |
| 03              | 1      | 1/1                   | Open        |
| 04              | 1      | 0/2                   | Open        |
| 05              | 1      | 2/2                   | #17         |
| incident-1      | 1      | 2/2                   | #17         |

The last case reuses seven responses from an older run. These are five fresh trials and one targeted continuation. The two historical patch layouts are shared byte for byte. The live 0.3 negative control distinguishes a denial from a mismatch with the quota specification.

## Exercise a packed plugin

Install the container runner dependencies from the repository root. Cold setup downloads dependencies.

```sh
work=$(mktemp -d)
runner=tests/integration/harbor/runner
uv venv --python 3.12 "$work/venv"
python="$work/venv/bin/python"
uv pip install --python "$python" -r "$runner/requirements.txt"
```

Run the four scripted cases on each pinned host with Docker Compose. Use a fresh output directory on each run. A cold build downloads images and the DSH packages.

```sh
pnpm run build
pnpm --config.ignore-scripts=true pack --pack-destination "$work"
for host in 0.3.0-rc.5 0.4.0-rc.1
do
  "$python" -B "$runner/container_cases.py" --host "$host" --plugin "$work"/dsh-swarmbeat-*.tgz --out "$work/scripted-$host" || exit 1
done
```

| Case                  | Expected evidence                                                                   |
| --------------------- | ----------------------------------------------------------------------------------- |
| `Script`              | Reward 1, one independent approval and a closed board                               |
| `LeadingBom`          | The same results with U+FEFF before the completion marker                           |
| `SubmitBeforeWriting` | A failed read stops the trial before a verdict. No approval or closure is certified |
| `MonitorRecovery`     | One host Tick, a directed Monitor alert and Coordinator closure on an ordinary task |

The last two trials intentionally return nonzero. The suite checks the failure reason or the full Monitor sequence before counting the case as passed. The ordinary task stays unassigned and has no independent review, which the standard scripted pass requires.

The driver normally exits after 15 seconds of idle time. An available active Monitor and Worker get up to two extra Monitor intervals. The first scheduled check can fall less than one interval after progress. The trial deadline still applies.

The runner reads host pins from `types/dsh-03` and `types/dsh-04`. It verifies the installed bundle digest, one matching `/swarmit` command and successful result, and a single copy of the goal in the root user message. The Coordinator and Worker receive full access only in the disposable container. The local task uses a separate scorer without network access. Scripted trials always report `liveTaskPassed: false`. To run only the standard case, use `run.py` with the same arguments and add `--scripted`.

### Real API acceptance

Only run after explicit budget approval. Supply `DEEPSEEK_API_KEY` to the controller process. The container gets a temporary proxy token. Choose one host, one case and an approved per-trial limit. Each invocation has a separate budget.

```sh
"$python" -B "$runner/run.py" --host "$host" --plugin "$work"/dsh-swarmbeat-*.tgz \
  --out "$work/live-$host" --live --max-usd "${APPROVED_USD:?set the approved limit}"
```

The controller requests `deepseek-flash` with thinking disabled. Before spending, check the [price table](https://api-docs.deepseek.com/quick_start/pricing/) against `model.py`. The 2026-12-28 peak rates in USD per million tokens are 0.006 for cache hits, 0.30 for misses and 1.20 for output. Each call reserves up to 1,048,576 input and 8,192 output tokens, or USD 0.3244032. Calls are serialized. Unsettled usage keeps its reservation. A provider failure, an insufficient balance or the 180-request guard stops the trial. The CLI ceiling is USD 1 per invocation. Add all previous commitments before authorizing retries.

Only a complete stream ending in `stop` or `tool_calls` allows the next queued request. An interrupted response with trustworthy usage is charged once in the ledger and stops the trial. If a response chunk names another model or omits the model, the controller stops, retains the reservation and reports `committedUpperUsd: null`. Flash rates cannot bound the cost of an unknown model.

Read `summary.json` even on a nonzero exit. `environmentComplete` indicates that the evidence and grading path completed. A live task pass also requires reward 1, closure and all requested independent reviews. Check `accepted` to tell whether independent review was exercised. Incomplete runs can have a `lastObserved` checkpoint. Keep the entire output private. It contains task data, session events, board records and, for live trials, the per-call `usage.jsonl` ledger. Use the provider invoice for actual charges.

## Held-out validation

The [lock](../../fixtures/harbor/validation.json) pins one [Terminal-Bench 2.0 revision](https://huggingface.co/datasets/harborframework/terminal-bench-2.0/tree/f2e8c75e23add71613117eecc9498f53bcd7e04e) on Hugging Face. Buckets use the publisher's expert time estimates in minutes. They do not predict model duration or cost.

| Horizon              | Tasks and expert minutes                                                              |
| -------------------- | ------------------------------------------------------------------------------------- |
| Short, ≤20           | `fix-git` 5, `constraints-scheduling` 15, `cobol-modernization` 20                    |
| Medium, >20 and <120 | `multi-source-data-merger` 30, `regex-log` 45, `log-summary-date-ranges` 75           |
| Long, ≥120           | `cancel-async-tasks` 120, `headless-terminal` 120, `schemelike-metacircular-eval` 300 |

Use `"$python" -B "$runner/validation.py" all --out "$work/pins"` to verify published task files without model calls. Replace `all` with a horizon or a single ID. The digest covers sorted SHA-256 lines for `instruction.md`, `task.toml` and `tests/**`. No upstream solution is fetched.

For a separately approved validation run, add `--validation <id>` to the live command and use a fresh output path. The runner fetches the pinned tree again and overlays the plugin on the pinned Linux amd64 image. It keeps the image working directory, task instruction, verifier scripts and timeouts. The agent has a controller allowlist. The upstream verifier runs in the shared environment with public network access for its dependencies. Run these tasks on a disposable machine. Report each group separately from local patch grading. Do not use held-out answers to tune a prototype.

## Offline prototype

`prototype.ts` reads events in order. Letter IDs represent tasks in one round. Assignment numbers identify binding changes. The independent cases have one author. `ready` means the current owner can submit to a live verified reviewer. The number on a tool result counts later raw requests carrying that exact result, including repeated context. One request can carry two results. The fixtures omit request bodies, identities, timestamps, credentials and paths.

Compare unchanged behavior, appended feedback, one guarded wait, a broad guard, compact feedback and a stop observation. Use a copy only for the rendered text. The compact view suppresses repeated hints and existing unread warnings take priority. The probes neither post, submit, assign nor close. A match only identifies an opportunity. Blocking a wait changes later turns, so request and cost savings cannot be extrapolated from the trace.
