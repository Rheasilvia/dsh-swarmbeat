# Paired evaluation of swarm scheduling policies

Status: ready-for-agent

Design approved. Implementation and live experiments are pending. Both groups require the [explicit fork contract](explicit-forks.md).

## Problem statement

Scripted scenarios can show whether a worker received a fact. They prescribe the scheduling decision, so they cannot show whether a model makes better choices when its instructions change. Counting forks or observing a coordinator's `[done]` also leaves the deliverable unchecked.

Maintainers need a reproducible comparison that can detect lost requirements even when average completion rates improve.

## Solution

Build a standalone A/B evaluation tool that runs the same task under two scheduling policies in isolated environments. Compare independently checked deliverables first, then elapsed time and cost at comparable quality. Keep routine protocol checks offline. A maintainer explicitly starts each live comparison.

## User stories

1. As a maintainer, I want both groups built from one revision so that an unrelated runtime change cannot explain the result.
2. As a policy author, I want to evaluate coordinator guidance, worker guidance, and tool descriptions together so that they convey a consistent policy.
3. As a user, I want ordinary sessions excluded from experiments so that my work and history stay private.
4. As an evaluator, I want equivalent starting histories in isolated sessions so that neither group can learn from the other's work.
5. As an evaluator, I want to validate the deliverable against hidden checks so that a completion message cannot conceal missed requirements.
6. As a maintainer, I want results by task type so that an improvement in one category cannot hide a repeatable failure in another.
7. As an operator, I want explicit time and spending limits so that a stalled run cannot consume the remaining budget unnoticed.
8. As a reviewer, I want enough sanitized evidence to repeat a failed pair and verify the adoption decision.

## Implementation decisions

### Experiment boundary

Keep the runner, fixtures, group selection, and reports outside the published plugin. The runner accepts a source revision, two versioned wording variants, a fixture set, a host and model configuration, a per-run time limit, and a total budget. No live experiment starts without these limits.

Build two temporary plugins from the same commit and dependency lock. Group A uses the baseline wording. Group B changes only coordinator and worker scheduling guidance and tool descriptions. It favors reuse for follow-ups, cold starts for independent work, and explicit forks for history-dependent branches or handoffs.

Verify the allowed text changes before loading either package. Compare effective role prompts and tool definitions after accounting for fixture identities. Reject unrelated differences, including changes to tool schemas, available capabilities, permissions, and fork behavior. Record both package digests. A result applies to the combined wording change.

### Paired execution

Use the six cases in the [experiment plan](../fork-evaluation.md#screen-six-task-types). Cover independent development, a multi-turn change, parallel investigation, worker handoff, independent verification, and follow-up work. Start with one fixture per category and three paired repetitions, totaling 18 pairs and 36 planned runs.

For every run, create a disposable profile, root session, board, and working copy. Rebuild the prior turns from the same script and verify their facts and boundaries. Supply an identical goal and allow the model to make the scheduling decision. Alternate which group runs first across pairs. Hold host, model settings, resources, permissions, and timing rules constant. Evaluate additional models or hosts in separate comparisons.

Stop a run at its time limit. Stop the experiment when its total budget is exhausted. Distinguish incomplete pairs, infrastructure failures, timeouts, and cases never started. Leave missing outcomes visible.

### Results and adoption

Keep the answer key outside the working copy and model context. A task passes only when the deliverable passes every required check and preserves every critical constraint. Record the selected strategy, actual fork point, reuse, repeated investigation, and completion messages separately for diagnosis.

For each category, report accepted and attempted counts, critical checks passed, missed constraint identifiers, and the four paired outcomes. Include elapsed time through acceptance and total spending across attempts divided by accepted tasks. Mark cost per accepted task unavailable when usage data is missing or no task passes.

Recheck a new critical failure in an independent pair under the same conditions. If A passes and B again misses that constraint, block adoption regardless of aggregate gains. Expand categories that differ and repeat before drawing conclusions. Prefer stable quality improvements without critical regressions. At comparable quality, prefer shorter elapsed time, then lower cost. Keep the baseline when evidence is inconclusive.

## Testing decisions

Test the runner through its experiment input and resulting report. Reuse scripted host fixtures for deterministic checks. Reserve live model runs for measuring autonomous decisions.

| Offline check                                                             | Observable outcome                                                            |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Change a permission or tool schema in one group                           | The runner rejects the comparison before model calls.                         |
| Seed different initial facts or leak a file between groups                | The affected pair is invalid and cannot count as a win.                       |
| Run the full pilot with a scripted provider                               | The report contains 18 pairs, three per category, with alternating run order. |
| Emit `[done]` while missing a required constraint                         | The task fails acceptance and names the missed constraint.                    |
| Introduce a repeated critical failure in one category and gains elsewhere | The report blocks adoption and identifies the failing pair.                   |
| Exhaust a time limit or total budget                                      | The runner stops at the applicable limit and reports incomplete coverage.     |
| Inspect a normal release archive                                          | It contains no experiment runner, group selector, fixture, or report.         |

## Out of scope

Production traffic splitting, automatic rollout, changes to the host fork mechanism, and attributing an effect to an individual instruction are outside the first experiment.

## Further notes

The [evaluation plan](../fork-evaluation.md) defines fixture examples, measurement rules, and evidence to retain. The initial 36 runs are a screening exercise. No live results are claimed.
