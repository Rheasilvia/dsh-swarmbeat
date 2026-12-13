# Evaluating fork decisions in SwarmBeat

The first experiment asks whether revised guidance on reuse, cold starts, and forks helps workers satisfy more user requirements. The design is approved. The reusable A/B tool and the live experiment are pending.

Use [the glossary](../GLOSSARY.md) for the distinction between a finished swarm and an accepted task. Both groups follow [the same fork contract](adr/0017-explicit-forks-and-transcript-boundaries.md). The [runner specification](specs/scheduling-policy-evaluation.md) defines the experiment inputs and report requirements.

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

Keep the A/B runner, fixtures, group selection, and reports outside the shipped plugin. Live experiments are opt-in. They use disposable profiles and synthetic tasks, independent of normal user sessions.

1. Pin one source revision with the shared fork behavior, a lockfile, build tools, DSH version, model and settings, permissions, worker limit, workspace mode, and wake timing. Set a per-run time limit and a total experiment budget before starting.
2. Build two temporary plugin packages from that revision. A uses the baseline wording. B changes the coordinator guidance, worker guidance, and tool descriptions together. B recommends reusing a suitable waiting worker, starting independent work fresh, and forking when a parallel investigation or handoff needs prior history. Both groups have the same tools, schemas, capabilities, and runtime rules.
3. Check the input diff against the approved text regions. Compare the effective prompts and tool definitions for the same fixture, verify the remaining inputs match, and record package digests. Reject unrelated differences. The experiment estimates the effect of the complete wording change. Isolating any one instruction would require a separate comparison.
4. For each pair, create separate root sessions, boards, profiles, and working copies. Reconstruct the same initial history from a script, verify the required facts and turn boundaries, then issue the same `/beat` goal. Keep the scheduling choice open. Reopening an earlier swarm would carry history into the next run.
5. Alternate A-first and B-first across pairs. Stop a timed-out run and record its outcome. Stop the experiment at its budget limit and list unrun cases separately. Keep incomplete pairs visible. Run other models or hosts as separate comparisons.

## Screen six task types

Use one versioned fixture per row and three paired repetitions. That gives 18 pairs and 36 planned runs. The examples below illustrate independent checks. Keep the answer key outside the working copy and model context.

| Task type                | Example setup                                                                                     | Independent acceptance check                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Independent development  | Two modules have disjoint ownership and a shared interface.                                       | Both module suites and the interface check pass. No out-of-scope edits occur.                                                                |
| Multi-turn change        | Earlier turns set five retries and a required header. The dispatch turn changes the limit to two. | A hidden test checks both the retained header and the new limit.                                                                             |
| Parallel investigation   | An earlier investigation ruled out one cause. Two branches have different faults.                 | Verify both causes against reproducible failures and supporting evidence. Record repeated investigation separately.                          |
| Worker handoff           | A previous worker completed one part and recorded an important constraint before termination.     | The successor preserves the completed work, satisfies the constraint, and finishes the remaining task. The original member stays terminated. |
| Independent verification | An author claims success on a change containing a known defect.                                   | The review identifies the defect with a reproducer and leaves the product files unchanged.                                                   |
| Follow-up work           | A waiting worker has a working implementation. A new edge case is requested.                      | The original tests and the new edge-case check pass. Record whether the worker was reused.                                                   |

## Decide whether to adopt the change

Score each deliverable independently against the task's fixed checks. Require every critical constraint for a pass. Record the coordinator's `[done]`, source selection, actual fork point, recovery attempts, duplicate investigations, and worker reuse separately. These help explain outcomes. Never award points for choosing a particular tool.

Report outcomes for each task type and group.

- Give accepted and attempted counts, the fraction of critical checks passed, and the IDs of missed constraints. Count a paired win when only B passes and a loss when only A passes. Show pairs where both passed or both failed separately. Separate timeouts, infrastructure errors, and unrun cases. A timeout without a verified deliverable counts as an unsuccessful attempt. Resolve invalid pairs before drawing conclusions.
- Compare elapsed time from dispatch through independent acceptance. Show failed and timed-out durations separately. For cost per accepted task, include spend on unsuccessful attempts in the numerator. If there are no accepted tasks or no reliable usage data, mark the metric unavailable.
- Keep case IDs, repetition, order, package digests, settings, outcomes, and sanitized evidence. Exclude credentials and private conversations.

Recheck a new critical failure in a fresh pair under the same conditions. If the baseline passes and the candidate again misses the same constraint, block adoption even if the overall pass rate rises.

The first 36 runs screen for differences. Expand affected categories with additional examples and repeat the comparison before adopting a change. Prefer a consistent improvement in task acceptance and requirement retention with no reproducible critical regression. At comparable quality, prefer lower elapsed time, then lower cost. If the evidence remains mixed or the budget stops the comparison, report the uncertainty and keep the baseline.
