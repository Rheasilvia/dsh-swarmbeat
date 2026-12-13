# 0018. Harbor evaluation architecture and adoption gates

- **Status**: Accepted
- **Implementation**: Pending
- **Date**: 2026-12-13
- **Related**: [ADR-0014](0014-modular-markdown-prompt-fragments-and-cache-friendly-assembly.md), [ADR-0017](0017-explicit-forks-and-transcript-boundaries.md)

## Context

Scripted Docker probes proved command activation, prompt assembly rewriting, `maxLiveWorkers` enforcement, and separate verifier execution, but scripted replies cannot measure autonomous scheduling judgment, real DeepSeek streaming and prompt-cache economics, or generalization across multi-file repositories. Naive paired evaluation introduces fatal confounders: mid-session policy switching breaks prefix cache and leaves conflicting instructions in context, HTTP `429` budget cutoffs trigger SwarmBeat's internal quota-recovery loop, silent stalls without `[done]` waste entire trial timeouts, single-file artifact lists fail multi-file code tasks, and uncalibrated single-track benchmarks mask ceiling effects or overfitting.

## Decision

1. **Controller-side live DeepSeek execution**: Authenticate live Harbor + DSH + SwarmBeat trials from the host controller or capture proxy using `DEEPSEEK_API_KEY`, passing only an ephemeral proxy session token inside task containers (`DSH_KEY_ENV`) and keeping `DEEPSEEK_API_KEY` out of containers, images, driver configs, manifests, logs, and reports. Default live smoke and pilot runs to `deepseek-chat` (non-thinking) while supporting `stream_options.include_usage`, `reasoning_content` pass-through (for `deepseek-reasoner`), versioned pricing snapshots (distinguishing `prompt_cache_hit_tokens`, `prompt_cache_miss_tokens`, and `completion_tokens`), and manifest-overridable default caps (smoke ≤ \$1, per-trial wall clock ≤ 5 minutes, 36-run pilot ≤ \$15).
2. **Quiescence convergence and non-`429` budget termination**: When `board.finished` remains false while the **Coordinator** and all non-auxiliary live **Workers** stay idle with no pending wake or coalesce timers beyond a configurable grace window (default 15s), exit cleanly as **Stalled Without Done** (`stalled_without_done`, distinct from `finished` and `timeout`) and still run independent grading. When inference coverage or total spend cap is exhausted, return a terminal non-`429` HTTP status (such as `402`) from the capture proxy and abort the driver immediately from the controller so SwarmBeat's `isQuotaError` (`429`) pause/model-switch recovery loop never fires.
3. **Symmetric History Fixture**: Generate prior turns for historical scheduling tasks deterministically via script without calling a live model, and mount each policy arm's wording from session startup for post-`/beat` histories. Both arms present one clean protocol prefix with zero mid-run `<system-reminder>` bloat or conflict and zero cross-trial DeepSeek server-side cache bleed.
4. **Dual-track test suite with cached overlay images**: Separate evaluation into **Track A** (6 development + 6 held-out lightweight SwarmBeat stateful tasks under git-baseline + workspace patch + offline `separate verifier`) and **Track B** (10–15 curated, digest-pinned Harbor Hub external benchmark tasks such as `terminal-bench@2.0`, layered into derived Docker images via overlay `FROM <base_image>` keyed by `(base_image_digest, dsh_pin, archive_sha256)` without altering `/app` or task verifiers). Score and report Track A, Track B, `separate` verifiers, and `shared` verifiers strictly separately without pooling.
5. **Four mandatory adoption gates and behavioral attribution**: Require (a) verifier self-checks (`oracle = 1`, `nop = 0`, missing-critical-constraint = `0`) before live runs, (b) baseline difficulty calibration to drop trivial ceiling or unsolvable floor tasks, (c) frozen **Held-out Suite** qualification requiring zero reproducible critical regressions and either net task-acceptance gain without category regression or ≥ 15% reduction in median time-to-acceptance or cost-per-accepted-task at comparable quality (plus no regression on Track B), and (d) folding winning prompt fragments and tool descriptions into production source (`src/shared/prompts/` and `src/host/plugins/tool-definitions.ts`) and re-verifying with all external rewrites disabled. Record DeepSeek prefix cache hit ratio, worker spawn/fork/cold-start/reuse breakdown, `read_board` empty polls, `park_guard` triggers, and unauthorized coordinator edits in every report.

## Considered options

- **Mid-session switching at dispatch**: Rejected for the main policy comparison because it injects a full `<system-reminder>` only on the candidate arm, invalidating prefix cache parity, inflating token cost, and sharing identical early turns across arms. Reserve hot-switching for its own isolated experiment if needed.
- **HTTP `429` budget cutoff**: Rejected because SwarmBeat intercepts `429` as an upstream provider quota error (`isQuotaError`), pausing the worker and waking the coordinator to switch models instead of halting the trial.
- **Runtime `install()` inside external Harbor Hub tasks**: Rejected because installing Node 24 and DSH per trial is slow, fragile across diverse base images, and introduces network/package-drift variance.
- **Single-track benchmarks**: Rejected because Harbor Hub benchmarks lack multi-turn/fork/kill SwarmBeat history, whereas synthetic SwarmBeat fixtures alone lack real-world codebase complexity.

## Consequences

The [Harbor runner specification](../specs/harbor-evaluation-infrastructure.md), [scheduling experiment specification](../specs/scheduling-policy-evaluation.md), and [evaluation plan](../fork-evaluation.md) must implement these invariants before running the live 36-run screening pilot or qualifying a candidate policy for release.
