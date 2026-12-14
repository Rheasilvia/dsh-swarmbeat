# Paired evaluation of swarm scheduling policies

Status: ready-for-agent

The [local Harbor probes](../harbor-evaluation.md) verified the integration with a scripted model. Design approved in [ADR-0018](../adr/0018-harbor-evaluation-architecture-and-adoption-gates.md). Live comparisons depend on the [Harbor runner](harbor-evaluation-infrastructure.md) and qualification against the [explicit fork contract](explicit-forks.md).

## Problem statement

Scripted scenarios can show whether a worker received a fact. They prescribe the scheduling decision, so they cannot show whether a model makes better choices when its instructions change. Counting forks or observing a coordinator's `[done]` also leaves the deliverable unchecked.

Maintainers need a reproducible comparison that can detect lost requirements even when average completion rates improve.

## Solution

Use the runner's paired design to measure the effect of scheduling guidance. Pin one packed SwarmBeat build and one configuration for this pilot. Compare independently checked deliverables first, then elapsed time and cost at comparable quality. Keep routine protocol checks offline. A maintainer explicitly starts each live comparison.

## User stories

1. As a maintainer, I want to change a policy file while keeping the exact same archive so that an unrelated runtime change cannot explain the result.
2. As a policy author, I want to evaluate coordinator guidance, worker guidance, and tool descriptions together so that they convey a consistent policy.
3. As a user, I want ordinary sessions excluded from experiments so that my work and history stay private.
4. As an evaluator, I want equivalent starting histories in isolated sessions so that runs cannot learn from one another.
5. As an evaluator, I want to validate the deliverable against hidden checks so that a completion message cannot conceal missed requirements.
6. As a maintainer, I want results by task type so that an improvement in one category cannot hide a repeatable failure in another.
7. As an operator, I want explicit time and spending limits so that a stalled run cannot consume the remaining budget unnoticed.
8. As a reviewer, I want enough sanitized evidence to repeat a failed pair and verify the adoption decision.

## Implementation decisions

### Experiment inputs

Follow the [runner's plan and preflight rules](harbor-evaluation-infrastructure.md#plan-an-experiment). A scheduling policy is one prompt variant containing the coordinator, worker and optional tool-description edits. An empty mapping preserves the shipped wording. Select the unchanged variant as the reference. Add further candidates through the manifest.

The test driver edits only approved passages of `agy-swarm:protocol` during DSH assembly. Check the actual role because the worker and verifier share fragments. Apply declared top-level tool-description changes at the provider adapter before capture. Use an identity mapping at both stages for the baseline. Record the DSH instructions and provider-visible differences separately. Preserve the original history, tool schemas, permissions, user input, briefs, tool results and fork semantics. A result applies to the combined wording change.

### Run one trial

Use the [isolated trial lifecycle](harbor-evaluation-infrastructure.md#apply-the-treatment) and [DSH command registry](../harbor-evaluation.md#activate-the-plugin). Require [DSH Full Access](../harbor-evaluation.md#require-dsh-full-access-in-harbor) for both arms from setup through dispatch. Verify the active swarm and the initial tool set before interpreting the first decision.

For historical tasks, use a **Symmetric History Fixture**: a deterministic setup script creates the required ended turns, worker identities and lifecycle states with zero live model calls during setup. On pre-`/beat` histories (_Multi-turn change_, _Parallel investigation_), mount each policy arm symmetrically at `/beat` activation. On post-`/beat` histories (_Worker handoff_, _Follow-up work_), mount each policy arm's wording from session startup so both arms run with a single clean protocol prefix, zero mid-run `<system-reminder>` duplication or instruction conflict, and zero cross-trial DeepSeek server-side cache bleed. Verify identical initial workspace files, board state, facts and turn boundaries with synthetic markers before the measured dispatch, and leave the scheduling choice to the model.

### Paired execution

Generate the schedule from the manifest. Each candidate has its own pairs against the named baseline. Key a pair by experiment, candidate, task version, initial history, host, model settings and repetition. Record the run order before dispatch. Follow a two-stage dual-track progression:

1. **Track A development pilot**: one candidate, six SwarmBeat stateful tasks (using git-baseline + workspace patch + offline `separate verifier`) and three repetitions, alternating which policy goes first (18 pairs / 36 planned runs; default `deepseek-flash`, default 5-minute trial limit and \$15 pilot cap). Use this stage only for screening and refining policy candidates.
2. **Frozen Held-out Suite qualification**: lock the refined candidate and evaluate it across both **Track A held-out** (6 independent SwarmBeat stateful tasks) and **Track B external benchmarks** (10–15 curated, digest-pinned Harbor Hub tasks such as `terminal-bench@2.0` via overlay cached images). Changing these inputs must change the schedule without a code edit.

Use the [runner's attempt accounting and limits](harbor-evaluation-infrastructure.md#schedule-cost-and-results). Live Harbor + DSH + SwarmBeat trials authenticate to the real DeepSeek provider on the controller via `DEEPSEEK_API_KEY` under the runner's credential-isolation and budget rules. Keep incomplete pairs, infrastructure failures, timeouts, `stalled_without_done` exits and unstarted cases visible. Analyze each DSH version, model and evaluation track (Track A vs Track B) strictly separately without pooling.

### Results and adoption

Keep the answer key outside the working copy and model context. Before any live run, pass mandatory **verifier self-checks** (`oracle = 1`, `nop = 0`, and missing-critical-constraint = `0`) and run **baseline difficulty calibration** on Track A tasks so trivial ceiling (100% pass) or unsolvable floor (0% pass) tasks are replaced before spending live pilot budget.

Check run integrity before interpreting a reward. Failed activation, different initial facts, a broken provider or an invalid verifier result invalidate the comparison even if a score exists. A valid task passes only when the deliverable passes every required check and preserves every critical constraint (including clean product paths on read-only verification tasks). Record behavioral attribution telemetry alongside acceptance: selected strategy, actual fork point, reuse, repeated investigation (`repeated_investigation`), completion status (`finished`, `stalled_without_done`, `timeout`), DeepSeek prefix cache hit ratio (`prompt_cache_hit_tokens / prompt_tokens`), spawned worker counts, empty `read_board` polls, `park_guard` triggers, `coordinator_workspace_edits`, and `unauthorized_coordinator_edits` across every task category.

For each track and category, report accepted and attempted counts, critical checks passed/total and pass rate, missed constraint counts, and the four paired outcomes. Paired reports support `prompt`, `build`, and `config` comparisons on both Track A (`development` and `held-out`) and Track B manifests. Include median elapsed time through acceptance and total spending across attempts divided by accepted tasks. Mark cost per accepted task unavailable when usage data is missing or no task passes.

Recheck any new critical failure in an independent pair under the same conditions. Require all four adoption gates before promoting a candidate:

1. Verifier self-checks (`oracle = 1`, `nop = 0`, missing-constraint = `0`) and baseline calibration passed;
2. Zero reproducible critical constraint regressions in any category (if the baseline passes and the candidate misses that constraint on recheck, block adoption regardless of aggregate gains);
3. On the frozen Track A **Held-out Suite**, either a net improvement in task acceptance without category regressions, or comparable acceptance quality with ≥ 15% reduction in median time-to-acceptance or cost-per-accepted-task (plus no regression on Track B external benchmarks);
4. **Source-merge re-verification**: fold the winning wording fragments into `src/shared/prompts/` and tool descriptions into `src/host/plugins/tool-definitions.ts`, disable all external DSH/proxy rewrites, and re-run held-out checks against the packed build before shipping. Keep the baseline whenever evidence is inconclusive.

## Testing decisions

Test the runner through its experiment input and resulting report. Reuse scripted host fixtures for deterministic checks. Reserve live model runs for measuring autonomous decisions.

| Offline check                                                                         | Observable outcome                                                                                                                              |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Select one policy, three policies or different names in the manifest                  | The schedule follows the manifest with the same plugin digest and no code edits.                                                                |
| Change a permission or tool schema, or supply a stale text match                      | Preflight rejects the comparison before live calls.                                                                                             |
| Send plain text through headless or break the provider after dispatch                 | A missing activation or driver failure invalidates the trial even if graded.                                                                    |
| Seed different initial facts or leak a file between trials                            | The affected pair is invalid and cannot count as a win.                                                                                         |
| Run the full pilot with a scripted provider                                           | The report contains 18 pairs, three per category, with alternating run order.                                                                   |
| Emit `[done]` while missing a required constraint                                     | The task fails acceptance and names the missed constraint.                                                                                      |
| Introduce a repeated critical failure in one category and gains elsewhere             | The report blocks adoption and identifies the failing pair.                                                                                     |
| Run `oracle`, `nop` and missing-critical-constraint checks on every Track A task      | Every task scores `1` on `oracle`, `0` on `nop`, and `0` while naming the missed constraint when a critical requirement is removed.             |
| Inspect baseline vs candidate requests on post-`/beat` **Symmetric History Fixtures** | Both arms carry one clean `agy-swarm:protocol` prefix from startup with zero `<system-reminder>` bloat and zero shared early-turn cache prefix. |
| Run both Track A held-out tasks and Track B Harbor Hub tasks in one evaluation        | Reports keep Track A and Track B strictly separate with independent attribution metrics and never pool scores across tracks or verifier modes.  |
| Fold candidate edits into `src/`, disable external rewrites and re-verify             | Captured provider requests from the new packed archive match the candidate text identically without any test-driver rewrite active.             |
| Exhaust a time limit or total budget                                                  | The runner stops via non-`429` cutoff or wall-clock limit and reports incomplete coverage.                                                      |
| Inspect a normal release archive                                                      | It contains no experiment runner, group selector, fixture, or report.                                                                           |

Before launching the full 36-run live pilot, run an opt-in, bounded real-model smoke check authenticated via `DEEPSEEK_API_KEY` through Harbor + DSH + SwarmBeat to verify live DeepSeek tool calling, prompt-variant delivery, real usage and cost capture, and independent grading on a small fixture. Routine offline checks remain credential-free.

## Out of scope

Production traffic splitting, automatic rollout, changes to the host fork mechanism, and attributing an effect to an individual instruction are outside the first experiment. When the proposal includes runtime changes, use a separate factorial plan with matched effective wording across builds. Do not merge its results into the paired pilot.

## Further notes

The [evaluation plan](../fork-evaluation.md) defines fixture examples, measurement rules, and evidence to retain.

**Branch status (`dev/fork-and-harbor-eval`)**: The local runner, Track A `development` suite, frozen 6-category Track A `held-out` suite, generic Track A/B scheduling and paired reporting (`prompt`, `build`, `config` axes), per-category critical-check reporting, and attribution metrics (`repeated_investigation`, `coordinator_workspace_edits`, cross-category `unauthorized_coordinator_edits`) are implemented. Prompt isolation, mandatory `/beat` delegation bounds, and Turn-1 unlock guidance are already folded into `src/` and require build-to-build / factorial comparison against prior pinned archives. Live Track A `held-out` runs, curated Track B Harbor Hub benchmark qualification, and Gate 4 final packed-build re-verification remain open before merging to `main`.
