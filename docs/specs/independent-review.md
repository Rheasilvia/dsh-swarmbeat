# Independent review under a member limit

Accepted 2026-12-28 for both admitted DSH generations. See [ADR-0039](../adr/0039-independent-review.md), [delivery and handoff](delivery-and-workspaces.md) and [the context budget](../adr/0038-model-context-budget.md).

## Failure cases

With a two-member limit, Harbor `55-quotas-r7-02` declared independent reviews before admitting two Workers. Six attempts to add a Verifier failed. Both authors submitted without a reviewer. Swapping owners left both occupied, with each task pointing at a submission from an older assignment. The external reward was 1 despite zero Verdicts and a rejected close. In run 03 an Auditor's update entered review without a Submission. The Coordinator killed the Auditor to free a seat. In `26-quotas-r7`, binding a Verifier after submission caused three stale verdict attempts before the author submitted again.

## Admission and recovery

- For a finite limit, count non-Coordinator members that still occupy a seat, unpublished reservations by name and the entire proposed batch. A reservation and its published member consume one seat. Recheck after asynchronous planning, reserve before yielding and release on every exit.
- While any current-round independent Task lacks valid acceptance, leave space for one implementing Worker and one distinct Verifier. Count public capabilities. Either can join first. A single pair can cover several Tasks. A role reservation protects capacity only. A manually paused or retiring member and a starting member without a bound conversation cannot act as a ready reviewer. Preserve the confinement check on approval.
- Ordinary work uses the entire limit. An `add` Task reference grants no ownership. Creating an independent Task, upgrading a policy, reopening work or revoking approval can restore demand. Closing an earlier round leaves its untouched Tasks outside the next round's check. Restart preserves the round.
- If a late declaration or a lower limit makes the current roster insufficient, retain the independent requirement and block closure. Explain the missing role and the affected assignments on a failed add. With one seat the two distinct roles cannot coexist. Never silently downgrade, elevate a Worker or exceed the configured limit.
- At capacity, the Coordinator may transfer responsibility in one direction to an eligible Worker after checking the work. Retire the unencumbered member only after stop confirmation, pause checks and workspace handoff. Add the missing role, assign the Verifier and have the owner recheck and submit. A blocked step keeps the evidence and member history. No automatic kill, discard, resume, role switch or model request.

## Task and review contract

| Operation                     | Required effect for independent work                                                                                                                                                                                                                                                                        |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create or assign              | Reject ineligible or retiring assignees. Keep the owner and Verifier separate. A member becoming unavailable cannot authorize a fresh submission.                                                                                                                                                           |
| Prepare evidence              | Board and Stage may hold work before a Verifier is assigned. An update cannot manufacture a review or silently consume submission fields.                                                                                                                                                                   |
| Submit                        | Require the current Worker owner and an assigned, available Verifier. Enter review and bind the Submission to the current assignment and acceptance criteria. Clear old waiting details.                                                                                                                    |
| Wait or block                 | A valid pending review remains the Verifier's responsibility. Reject edits that evade that responsibility. Use explicit reopening, reassignment or a returned Verdict to withdraw it.                                                                                                                       |
| Change assignment or criteria | Invalidate current pointers in the same Task change. This includes reviewer-only changes. An A to B to A reassignment cannot restore an earlier delivery, even for a parked recipient. Preserve immutable history and require a fresh Submission. Respect revision conflicts and existing retry identities. |
| Decide                        | Only the designated independent Verifier can decide the current Submission. Revalidate evidence and confinement for acceptance. Return to work on rejection. Clear obsolete waiting details on completion.                                                                                                  |
| Retire                        | Check actual pending reviews and unfinished ownership at the final commit. Recheck concurrent assignment and retirement. Do not release a seat based on a state label.                                                                                                                                      |
| Read and recover              | Present current facts consistently to tools, live snapshots, hints, retirement and closure. Ignore stale pointers without rewriting historical events. A valid approval survives later loss of a member. Evidence changes still revoke acceptance.                                                          |

Use the existing serialized Task commits, assignment version and explicit delivery rules. A status post or textual ACCEPT cannot settle a Task. Task metadata alone never wakes members. Preserve manual pause, idempotent retries and private root protections. Keep system prompts, tool definitions and skills unchanged.

## Acceptance

1. Reproduce both failure sequences with isolated scripted sessions. Exercise both role orders, batch and concurrent adds, failed starts, ordinary work, one seat, late policy changes and reopened rounds.
2. Cover missing or retiring reviewers, stale owner and reviewer assignments, missing Submissions, outstanding reviews hidden by waiting, legacy reads, evidence changes, duplicate decisions and safe handoff. Run the protocol checks and full offline suite.
3. Run the frozen Harbor quotas trial with the candidate archive. Verify installed bytes, real provider calls, role admission, tool results, immutable events, effective Task state and the closing post. Report ordinary-only and replay-assisted trials separately. Require a fresh independent review path with distinct principals, current evidence, one accepted Verdict per completed Submission and a successful close without a forced kill.

## Validation on 2026-12-28

The two new suites cover 33 cases. The full offline run passed 1,307 tests with both SDK type checks. A separate Harbor run used DSH 0.4.0-rc.1, deepseek-flash, the original quotas trial 55 settings and a two-member limit. Each fresh run passed all five product checks. The sessions showed different outcomes.

| Fresh run | Independent tasks | Accepted verdicts | Outcome                                                                                                                                                                                         |
| --------- | ----------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 01 and 02 | 0 each            | 0 each            | Both closed with ordinary tasks. Presence of a Verifier alone does not qualify.                                                                                                                 |
| 03        | 1                 | 1                 | The owner could only submit after assignment. The Coordinator read the decision and ended its turn without closing the board.                                                                   |
| 04        | 2                 | 0                 | The Host refused a second Worker, a policy downgrade and premature closure. No owner submitted. Both tasks stayed blocked without submission pointers.                                          |
| 05        | 2                 | 2                 | One Worker and one Verifier covered both tasks. Two premature submissions were rejected. After assignment both accepted submissions matched the delivered file and the board closed at post 17. |

A separate incident replay used seven recorded responses from the old run 02 through the competing Worker adds. The next 101 requests were live. The Host rejected the second Worker, refused premature submission and blocked closure while the second task was unassigned. The same pair completed both reviews and closed at post 17. No run exceeded the limit or killed a member. These observations establish specific paths and leave autonomous completion dependent on model choices.
