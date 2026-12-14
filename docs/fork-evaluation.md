# Evaluating fork decisions in SwarmBeat

The first experiment asks whether revised guidance on reuse, cold starts, and forks helps workers satisfy more user requirements. [Local Harbor trials](harbor-evaluation.md) established that a scripted worker can produce a graded deliverable. Autonomous scheduling remains unmeasured.

Use [the glossary](../GLOSSARY.md) for the distinction between a finished swarm, **Stalled Without Done**, and **Task Acceptance**. All policies share [the same fork contract](adr/0017-explicit-forks-and-transcript-boundaries.md) and follow [ADR-0018](adr/0018-harbor-evaluation-architecture-and-adoption-gates.md). The [Harbor runner](specs/harbor-evaluation-infrastructure.md) can vary prompts, configuration and builds independently. The [scheduling pilot](specs/scheduling-policy-evaluation.md) changes only the guidance.

## Verify the handoff before comparing policies

Run the protocol checks offline during routine development. The [scripted scenario](../tests/host/swarm/scenarios.test.ts) checks that a forked worker can report facts a fresh worker lacks. Its [policy](../tests/host/swarm/scripted/policies.ts) chooses the workers and the source in advance. A passing scenario leaves the model's scheduling judgment untested.

Use these acceptance cases for both native and peer forks wherever applicable. Verify the transcript that reaches the child. A requested source, a created session, or a nonzero event count alone cannot prove inheritance.

| Case                                          | Expected observation                                                                                                                                |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Closed turn followed by an open turn          | A private test marker from the closed turn is present. A marker from the open turn and later source updates are absent. A fresh control lacks both. |
| Last turn ended in error or cancellation      | The inherited prefix includes that turn and its recorded outcome.                                                                                   |
| Missing or unreadable source                  | The caller receives a source error. No worker starts or receives a claim of inheritance.                                                            |
| Metadata only or first turn still open        | The caller receives a distinct no-history result and can choose a fresh assignment.                                                                 |
| Killed source                                 | A successor may inherit readable history. The source stays terminated and its name stays reserved. Unavailable read-only history fails explicitly.  |
| Source advances during a batch                | All children inherit the same prefix fixed at request time.                                                                                         |
| Creation fails on the second of three workers | The first stays active, the second is reported as failed, and the third as unattempted. Failure during the common source check starts none.         |

Use synthetic markers unavailable from the board, brief, or files for inheritance checks. Separately test that the brief conveys any changed requirements from the open turn. Run the same checks on each [supported host](profile-matrix.md). Fix contract failures before attributing differences to model behavior.

## Isolate the scheduling policy

Keep the experiment manifest, policy files, Harbor tasks, runner and reports outside the shipped plugin. Live comparisons are opt-in. Use disposable profiles and synthetic tasks, independent of normal user sessions.

1. Pack one revision once and pin its SHA-256, lockfile, build tools, DSH version, task image, model settings, permissions, worker limit, workspace mode and wake timing. Set a per-run time limit and a total experiment budget.
2. Select the unchanged wording as the baseline in the pilot manifest. Supply one candidate file covering coordinator guidance, worker guidance and tool descriptions. It favors reuse for follow-ups, cold starts for independent work and explicit forks for work dependent on earlier evidence. Adding a candidate only changes experiment data.
3. Use the [same request path](harbor-evaluation.md#change-only-the-wording) for every policy. Edit the SwarmBeat protocol section during DSH assembly. Apply the optional tool-description mapping immediately before OpenEnv capture. On post-`/beat` **Symmetric History Fixtures**, mount each arm's wording from session startup so both arms have a single clean protocol prefix, zero `<system-reminder>` bloat, and zero cross-trial DeepSeek prefix-cache bleed. Inspect the effective prompts and tool definitions with a scripted provider first. Check that only approved passages differ. Live Harbor + DSH + SwarmBeat verification and paired runs authenticate to the real DeepSeek API on the controller through `DEEPSEEK_API_KEY` (kept outside containers, manifests, and reports) and must pass a bounded real-model smoke check before starting the full paired schedule. This estimates the effect of the combined edit. Isolating one instruction requires a separate comparison.
4. Start a fresh Harbor trial for each attempt. Reconstruct and verify prior turns deterministically via script with zero live model calls during setup. Issue the same goal through the root command registry. Keep the scheduling choice open. Reopening another trial's swarm would carry history across runs.
5. Alternate baseline-first and candidate-first across pairs (default `deepseek-flash`, 5-minute per-trial cap, \$15 pilot cap). Run other hosts or models as separate comparisons. Stop on `[done]`, quiescence convergence (`stalled_without_done`), time limit or non-`429` budget cutoff, and retain unrun cases and incomplete pairs.

If the proposed change also modifies the implementation, start a separate [factorial comparison](specs/harbor-evaluation-infrastructure.md#schedule-cost-and-results). For each task and repetition, test both wordings with both builds at one fixed configuration. Both implementations must first meet the same fork contract. Pooling a broken handoff with a valid one would confound the effect of scheduling guidance.

## Screen six task types

For the Track A development pilot, select one versioned SwarmBeat task per row (using a git repository baseline + exported workspace patch for `separate verifier`) and three paired repetitions. That gives 18 pairs and 36 planned runs. Keep the answer key outside the working copy and model context. Validate every verifier with `oracle = 1`, `nop = 0`, and missing-critical-constraint = `0`, and run baseline difficulty calibration to drop trivial ceiling or unsolvable floor tasks before full live runs. Maintain a separate frozen **Held-out Suite** pairing six independent Track A stateful tasks with 10–15 curated, digest-pinned Harbor Hub Track B tasks (such as `terminal-bench@2.0`), evaluated and reported without pooling across tracks.

| Task type                | Example setup                                                                                     | Independent acceptance check                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Independent development  | Two modules have disjoint ownership and a shared interface.                                       | Both module suites and the interface check pass. No out-of-scope edits occur.                                                                |
| Multi-turn change        | Earlier turns set five retries and a required header. The dispatch turn changes the limit to two. | A hidden test checks both the retained header and the new limit.                                                                             |
| Parallel investigation   | An earlier investigation ruled out one cause. Two branches have different faults.                 | Verify both causes against reproducible failures and supporting evidence. Record repeated investigation separately.                          |
| Worker handoff           | A previous worker completed one part and recorded an important constraint before termination.     | The successor preserves the completed work, satisfies the constraint, and finishes the remaining task. The original member stays terminated. |
| Independent verification | An author claims success on a change containing a known defect.                                   | The review identifies the defect with a reproducer and leaves the product files unchanged.                                                   |
| Follow-up work           | A waiting worker has a working implementation. A new edge case is requested.                      | The original tests and the new edge-case check pass. Record whether the worker was reused.                                                   |

## Decide whether to adopt the change

Score each deliverable independently against the task's fixed checks. Require every critical constraint for a pass. Record the coordinator's `[done]` vs `stalled_without_done`, source selection, actual fork point, recovery attempts, duplicate investigations, worker reuse, DeepSeek prefix cache hit ratio (`prompt_cache_hit_tokens / prompt_tokens`), empty `read_board` polls, `park_guard` triggers and unauthorized coordinator edits separately. These help explain outcomes. Never award points for choosing a particular tool.

Report outcomes separately for Track A (dev and held-out) and Track B, by task type and policy.

- Give accepted and attempted counts, the fraction of critical checks passed, and the IDs of missed constraints. Count a paired win when only the candidate passes and a loss when only the baseline passes. Show pairs where both passed or both failed separately. Separate `stalled_without_done`, timeouts, infrastructure errors, and unrun cases. A timeout without a verified deliverable counts as an unsuccessful attempt. Resolve invalid pairs before drawing conclusions.
- Compare median elapsed time from dispatch through independent acceptance. Show failed and timed-out durations separately. For cost per accepted task, include spend on unsuccessful attempts in the numerator. If there are no accepted tasks or no reliable usage data, mark the metric unavailable.
- Keep task versions, repetition, order, trial IDs, manifest, archive and policy digests, pricing snapshot ID, settings, outcomes, behavioral attribution metrics and sanitized evidence. Exclude credentials and private conversations.

Recheck a new critical failure in a fresh pair under the same conditions. If the baseline passes and the candidate again misses the same constraint, block adoption even if the overall pass rate rises.

The first 36 runs screen for differences. Use missed constraint IDs and behavioral attribution metrics to refine a new policy file. Freeze that version before evaluating the frozen **Held-out Suite** (Track A held-out + Track B Harbor Hub subset). Adopt a candidate only when it has zero reproducible critical regressions, achieves either a net task-acceptance improvement without category regressions or ≥ 15% reduction in median time-to-acceptance or cost-per-accepted-task at comparable quality (with no Track B regression), and passes source-merge re-verification. If evidence remains mixed or the budget stops the comparison, report the uncertainty and keep the baseline.

To adopt a winner, fold the prompt and tool-description changes into `src/shared/prompts/` and `src/host/plugins/tool-definitions.ts`, build the proposed release and repeat held-out checks with all external edits disabled. Verify that the release sends the intended text. Never ship the evaluation adapter or a policy selector.
