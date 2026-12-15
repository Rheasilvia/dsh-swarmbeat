# Local Harbor experiments for SwarmBeat

Status: [Implemented locally](../../tests/integration/harbor/README.md). A scheduling policy still requires separate qualification.

The [local probes](../harbor-evaluation.md) exercised the DSH entry points with scripted replies. Design approved in [ADR-0018](../adr/0018-harbor-evaluation-architecture-and-adoption-gates.md). This specification covers the reusable runner. The [first scheduling experiment](scheduling-policy-evaluation.md) defines its own tasks and adoption criteria.

## Problem statement

A change can alter the instructions the model receives, the settings the plugin applies, or the implementation that executes a tool. Comparing two complete releases can show a difference while leaving its cause unknown. A successful Harbor job can also hide a missing plugin, ignored setting or failed driver.

## Solution

Resolve three independent inputs on the controller before launching an isolated trial. The ordinary plugin sees one installed implementation and its normal configuration. A test-only Cordis plugin applies the resolved role text and drives one real `/beat`. Only the controller knows the matrix, baseline, comparison labels and expected results.

## User stories

1. As a maintainer, I can change a prompt or supported setting without rebuilding SwarmBeat.
2. As a developer, I can compare two implementations without shipping an experiment selector or keeping an obsolete code path in production.
3. As a reviewer, I can verify the installed code, effective settings, model input and graded files for a specific attempt.
4. As an operator, I can preview the exact schedule and spending limit before authorizing live inference.

## Implementation decisions

### Repository layout

Keep the following proposed layout outside the published package. The runner owns the DSH image and installs the chosen archive. Task fixtures own only the task-specific setup, deliverable and verifier. Keep `.venv/` ignored and excluded from repo checks, and keep `tests/integration/harbor/dsh/*.mjs` compliant with the repository zero-comment policy (`verify:no-comments`).

```text
tests/integration/harbor/
  pyproject.toml
  uv.lock
  runner/                 manifest validation, scheduling, Harbor agent, capture, reports
  dsh/                    pinned image, overlay template, Cordis driver, prompt listener
  variants/
    prompts/              approved role passages and optional tool descriptions
    configs/              ordinary plugin settings
    builds/               source and artifact descriptors
    pricing/              versioned DeepSeek pricing snapshots
  experiments/            manifests
  suites/                 versioned Track A local & Track B Harbor Hub locks
tests/fixtures/harbor/
  tasks/<dev|held-out>/<category>/<id>/  task.toml, instruction.md, environment/ (git baseline), tests/, optional solution/
  histories/              synthetic prior turns and expected initial facts
  providers/              scripted replies for offline checks
.scratch/harbor/
  archives/<sha256>/      local packed builds
  jobs/<run-id>/          resolved plan and isolated attempt evidence
  reports/<run-id>/       sanitized summaries
```

Materialize a disposable Harbor task from a pristine fixture plus the selected runtime. Support two pinned task sources declared in `suites/`:

- **Track A (local SwarmBeat fixtures)** under `tests/fixtures/harbor/tasks/<dev|held-out>/<category>/<id>/`: initialize `/app` as a local git repository baseline. After the agent exits, export the workspace delta against that baseline commit as a complete patch (including untracked files) alongside any declared report artifacts to the offline `separate verifier`, which applies the patch onto a clean baseline, checks forbidden-path invariants (such as clean product code in review tasks) and runs hidden tests.
- **Track B (Harbor Hub external datasets)**: pin `dataset@version`, explicit task IDs and content digests. Build an **overlay cached Docker image** `FROM <base_image>` that layers pinned Node 24, `@deepseek-ai/dsh@<pin>`, packed `dsh-swarmbeat.tgz` and the test driver without modifying `/app` or the task's verifier, keyed by `(base_image_digest, dsh_pin, archive_sha256)`.

Keep the fixture digest separate from the generated image digest. Include the archive digest (and base image digest for Track B) in the image cache key. Configure Docker `host-gateway` mapping when running on Linux so containers reach the loopback-bound controller capture proxy via `host.docker.internal`, enforce agent-container egress isolation (proxy reachable, public internet blocked during trials), and do not mount either source checkout, the controller, a personal profile, the answer key or other variants in the agent workspace.

### Plan an experiment

This is the proposed selection portion of a manifest. Resolve each ID within its directory. A local DSH checkout is useful for reading a pinned tag. Execution uses the matching isolated CLI. Developer-specific paths stay out of shared files.

```yaml
suite: scheduling
host: 0.3.0-rc.1
permission_mode: danger-full-access
baseline: { prompt: shipped, config: standard, build: current }
matrix:
  prompt: [shipped, handoff]
  config: [standard]
  build: [current, candidate]
design: factorial
repetitions: 3
order: randomized-block
seed: 17
```

Freeze `permission_mode` as `danger-full-access` in every resolved plan. Reject other values and per-arm overrides before dispatch. Keep this DSH process setting outside the SwarmBeat config matrix.

Support a single combination, independent pairs against a named baseline, and the Cartesian product. Reject unknown or duplicate IDs, missing baselines, impossible combinations, unsupported hosts, mixed Track A / Track B pooling, missing pricing snapshots and unpinned inputs before dispatch. Print the expanded plan and estimated upper bounds without invoking a model. Freeze a resolved copy with content digests, order, model and sampling settings, pricing snapshot ID, transport, resource limits, permissions, repetition count, timeouts and budget. A file edit creates a new plan. A retry keeps the original inputs and gets a fresh attempt ID and environment.

| Input          | How to vary it                                                                                                                                 | Evidence required                                                                                                                                   |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt         | Apply approved replacements inside `agy-swarm:protocol` at DSH assembly. A tool-description experiment requires a separate declared transport. | Hash effective passages by role and tool state at the provider. Check their DSH source and distinguish any transport-only edits.                    |
| Configuration  | Generate one overlay for the installed `swarmbeat` row. Allow only supported, validated settings.                                              | Read the effective value on the activated swarm and exercise a behavior that depends on it in preflight.                                            |
| Implementation | Build a trusted revision once, with a recorded lockfile, build tools and any source patch digest. Cache by archive SHA-256.                    | Verify the archive before install and the installed host entry against its extracted bytes. Record the installed dependency graph and image digest. |

The [current configuration](../../src/host/config.ts) and [host wiring](../../src/host/service.ts) support `maxLiveWorkers` from 1 through 32 and forward `defaultWorkspaceMode` into [the orchestrator](../../src/host/swarm/orchestrator/orchestrator.ts), where omitted `workspace` arguments on `swarm add` apply it to ordinary workers and verifiers while read-only `monitor` and `narrator` roles force `inherit`. Reject `coordinatorCoalesceMs` as an input while the host supplies 1,200 ms directly, and continue excluding `defaultWorkspaceMode` from Harbor's [pinned experiment config schema](../../tests/integration/harbor/runner/schema.py): a requested workspace belongs in the task or tool arguments for initial configuration experiments. Do not expose arbitrary profile patches, executable policies or paths as experiment parameters.

### Apply the treatment

Use the [Harbor Full Access launcher and observer](../harbor-evaluation.md#require-dsh-full-access-in-harbor) in both tracks. Register the observer before creating the root, including during historical setup. Record the verified preset, sandbox, approval policy and member names separately from the verifier reward. Exclude invalid trials from policy comparisons and report their cause.

1. Use a fresh task container, working copy, HOME, DSH directories, profile and capture session for every attempt. Install exactly one archive in `custom`. Verify the installed entry before model access. Generate a read-only overlay from the resolved config and approved wording. Keep it stable until exit. Never apply a second variant to a running swarm.
2. Register the [DSH assembly listener](../harbor-evaluation.md#change-only-the-wording) before the first relevant model step. Resolve the member role without touching private host registry internals—read `agy-swarm:runtime` or read-only host role metadata so pending child first-turn assembly reliably distinguishes `worker`, `verifier`, `monitor` and `narrator`. Check the expected role and section. Require exactly one match per applicable edit. Preserve section metadata, identity, workspaces, tool schemas, available tools, permissions, briefs, prior messages and tool results. Reject an overridden or missing target. Avoid mutating frozen LLM requests.
3. Use the same listener for the identity control. For the default role-only experiment, OpenEnv captures without rewriting. If testing top-level tool descriptions, use the same restricted adapter immediately before capture for every condition. Label these edits as provider-only. A claim about stored tool descriptions requires a build containing the change.
4. For historical tasks, use a **Symmetric History Fixture**: replay a deterministic scripted setup in each fresh session with zero live model calls during setup, verify facts, ownership, lifecycle, ended turns and fork points before measuring, and mount each policy arm's wording from session startup on post-`/beat` histories. Both arms present one clean protocol prefix with zero mid-run `<system-reminder>` bloat or instruction conflict and zero cross-trial DeepSeek cache bleed. Reserve mid-history switching for dedicated hot-switch experiments and never pool them with symmetric comparisons.
5. Invoke the [registered command](../harbor-evaluation.md#activate-the-plugin) once for the measured goal. Verify activation, one delivery, initial tools and expected members. Observe child work and wake delivery until `board.finished === true`, quiescence convergence (**Stalled Without Done**: `board.finished === false` while the **Coordinator** and all non-auxiliary live **Workers** remain idle with no pending wake or coalesce timers past a configurable grace window, default 15s), budget/controller abort or wall-clock timeout. Flush the session and grade declared outputs (workspace git patch + declared artifacts for Track A, or pinned verifier for Track B). Keep driver exit (`finished`, `stalled_without_done`, `timeout`, `budget_aborted`), swarm completion and task acceptance as separate fields.

### Establish comparability

Before a live run, replay identical scripted requests for each build, role, history and tool state. Compare full provider requests after normalizing fixture identities and the declared edits. Pin the model, DSH version, baseline dependencies, permissions and all other controls. Treat a changed bundled prompt, tool schema or capability as an unexpected difference. An empty mapping means the text shipped by that particular archive. Require the same effective baseline text across builds for a logic comparison. Reject attribution if the inputs cannot be aligned. A separate end-to-end release comparison may report only the combined effect.

During autonomous trials, check the declared edit limits per request. The model's choices and later messages can diverge. Preserve the complete effective system instructions across DSH updates. Record the actual member, tool availability, model and usage for each call. Keep verifier results, execution failures and swarm completion distinct.

Pin the provider's support for mid-conversation system messages. Correlate the whole rendered section digest with the exact model request and DSH assembly. On some routes DSH encodes an update as a [user-role reminder](../harbor-evaluation.md#role-guidance-inside-dsh). Recognize it only through matching evidence from DSH. Never scan and replace text in user messages.

For fork experiments, qualify each build and host with the [history controls](../harbor-evaluation.md#verify-history-separately). Compare the child's inherited events to the exact source prefix and check a private marker at the provider. Keep the requested source, reported source, actual inheritance and deliverable score independent. A failed protocol control blocks live scheduling comparisons on that build even when all files pass.

### Schedule, cost and results

Group attempts by frozen plan, task version, history, host, model settings and repetition. Within each block, identify each cell by its prompt, configuration and build digests. Save the order before running. Join by these keys and raw Harbor trial IDs. Harbor aggregates can merge variants. Keep each host and model separate.

For two prompts and two builds at fixed configuration, run all four cells once per block. Compare prompts within each build and builds within each prompt. Report how much the prompt effect changes across builds. With six tasks and three repetitions this yields 18 blocks and 72 planned runs per host and model. Report incomplete blocks separately. A comparison with only the two diagonal cells measures the combined change.

Disable implicit retries. Account for setup, auxiliary calls, every worker, failed attempts and retries. Default live execution to `deepseek-flash` (non-thinking) while supporting streaming `stream_options.include_usage`, `reasoning_content` pass-through (for thinking mode), and a pinned versioned pricing snapshot separating `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens` and `completion_tokens`. Enforce default hard caps (overridable in the manifest) of smoke ≤ \$1, per-trial wall clock ≤ 5 minutes and 36-run screening pilot ≤ \$15, and require an explicit live-run flag plus explicit `max_tokens` to bound worst-case request cost. Reserve worst-case request cost before forwarding, reconcile actual usage and stop admitting requests when coverage is insufficient: return a terminal non-`429` HTTP status (such as `402`) from the capture proxy and abort the driver immediately from the controller so SwarmBeat's `isQuotaError` (`429`) pause/model-switch recovery loop is never triggered. An unbounded model route blocks paid execution. Authenticate live Harbor + DSH + SwarmBeat trials to the upstream DeepSeek API from the host controller or capture proxy via the `DEEPSEEK_API_KEY` environment variable paired with a pinned model and endpoint. Keep `DEEPSEEK_API_KEY` strictly on the controller: pass only an ephemeral capture-proxy session token into the task container (`DSH_KEY_ENV`), and never write or mount `DEEPSEEK_API_KEY` into the task container environment, task image, overlay or driver config, manifests, logs or sanitized reports. Fail closed before launching any container when a live run is explicitly requested and `DEEPSEEK_API_KEY` is unset or empty, while keeping routine offline checks independent of `DEEPSEEK_API_KEY`.

Verify driver exit (`finished`, `stalled_without_done`, `timeout`, `budget_aborted`), raw trial exceptions, capture completeness, initial state and verifier integrity before interpreting rewards. Report Track A vs Track B (and `separate` vs `shared` verifier modes) strictly separately without pooling. Track invalid runs, timeouts, `stalled_without_done`, valid failures and unstarted tasks separately. Report acceptance, missed critical constraints, elapsed time through acceptance and cost per accepted task, plus behavioral attribution telemetry (DeepSeek prefix cache hit ratio `prompt_cache_hit_tokens / prompt_tokens`, spawned worker counts, fork/cold-start/reuse breakdown, empty `read_board` polls, `park_guard` triggers and unauthorized coordinator edits). Mark cost unavailable if usage is incomplete or no task passes.

## Testing decisions

| Offline check                                                                                                                  | Observable result                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rename all variants, add a third prompt or request a single cell                                                               | Only the manifest and referenced data change. The preview and actual trial keys agree.                                                                                                                    |
| Install two archives with the same version and different code, then substitute a cached image                                  | A stale installed entry fails the trial before inference.                                                                                                                                                 |
| Downgrade a root or child on creation or later, omit its permission evidence or roll back a failed child                       | The trial is invalid even with a passing verifier. Each valid member has a distinct verified session with Full Access and approval policy `never`.                                                        |
| Set the worker cap to one and then two, keeping the first worker live                                                          | A second add is rejected only in the first case. An ignored setting fails preflight.                                                                                                                      |
| Attempt an ambiguous edit, select a complete prompt, change a schema or target the wrong member                                | Preflight rejects the request before paid calls.                                                                                                                                                          |
| Replay the same initial history on both supported DSH tags                                                                     | Each host independently preserves the required facts, active sections and effective instructions.                                                                                                         |
| Send an ordinary user message that quotes a role passage or reminder                                                           | The adapter leaves the message untouched. It cannot satisfy an absent DSH instruction.                                                                                                                    |
| Complete the file after a false inheritance notice                                                                             | Task acceptance succeeds, the protocol check fails and the build cannot enter the scheduling pilot.                                                                                                       |
| Lose one cell, retry another and exhaust the request budget                                                                    | The proxy returns a terminal non-`429` status (`402`), the controller aborts the driver without triggering `[quota]` recovery, and the report preserves the missing cell, every attempt and its spending. |
| Leave the swarm idle without `[done]` while all live members and timers are quiescent                                          | The driver exits at the grace window as `stalled_without_done` without waiting for full wall-clock timeout, and independent grading still runs.                                                           |
| Modify multiple files, add new files or edit a forbidden file in a Track A git-baseline task                                   | The exported patch applies cleanly in `separate verifier`, passes multi-file additions and fails forbidden product-file edits.                                                                            |
| Build Track B overlay images from pinned Harbor Hub tasks, then change `archive_sha256` or `dsh_pin`, or run alongside Track A | The cache key invalidates and rebuilds the overlay image without altering `/app` or the verifier, and reports keep Track A and Track B unpooled.                                                          |
| Break the driver while Harbor returns a numeric reward                                                                         | The trial is invalid. A valid but incorrect file still scores as a failure.                                                                                                                               |
| Inspect the release archive                                                                                                    | No runner, experiment identity, variant, synthetic task or report ships.                                                                                                                                  |

Scripted providers verify deterministic runner mechanics; end-to-end verification of the Harbor + DSH + SwarmBeat stack (real DeepSeek wire protocol, tool calling, streaming `stream_options.include_usage`, reasoning fields such as `reasoning_content` when enabled, mid-conversation `<system-reminder>` handling, prompt-cache and token usage billing, and autonomous `/beat` execution) requires explicit opt-in live-model checks backed by `DEEPSEEK_API_KEY` under strict trial and spending caps, skipped cleanly in offline runs when credentials are absent.

| Live-model check (opt-in, requires `DEEPSEEK_API_KEY`)                                                                                                                                                                                                | Observable result                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request a live run with `DEEPSEEK_API_KEY` unset or empty                                                                                                                                                                                             | Preflight fails closed before creating a container or starting inference.                                                                                                                                                                                                                                                                           |
| Run a bounded real-model Harbor + DSH + SwarmBeat smoke trial (`deepseek-flash`, ≤ \$1, ≤ 5 min) against the DeepSeek API via the controller capture proxy                                                                                            | `/beat` activates SwarmBeat, the model autonomously spawns and completes worker work, the separate Harbor verifier grades the deliverable, streaming `usage` (including `prompt_cache_hit_tokens` / `miss` / `completion`) and cost reconcile cleanly, and `DEEPSEEK_API_KEY` never appears in container env, driver config, trial logs or reports. |
| Run a bounded real-model check exercising approved `agy-swarm:protocol` wording edits, a configured `maxLiveWorkers` limit and a fork-history fixture on each targeted DSH host (plus `reasoning_content` pass-through when thinking mode is enabled) | Provider requests match the declared edit boundaries without schema mutation or unhandled parameter errors before scaling up to a full experiment.                                                                                                                                                                                                  |

## Out of scope

Production traffic assignment, hot-swapping an active session, loading arbitrary code from manifests, automatic promotion and model training are outside this runner.
