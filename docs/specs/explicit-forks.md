# Reliable context handoff for swarm workers

Status: ready-for-agent

Design approved in [ADR-0017](../adr/0017-explicit-forks-and-transcript-boundaries.md). Implementation is pending.

## Problem statement

A coordinator can ask a new worker to continue an investigation and receive a session that lacks the investigation. A native fork can start fresh during the first turn. A peer fork can fail with a host error or copy only metadata. When a source advances during a batch, workers assigned together can start with different evidence.

The caller needs to know what each worker actually received and which assignments are safe to retry.

## Solution

Keep follow-up work with a suitable waiting worker. Start independent workers with a self-contained brief by default. Request a fork when parallel work or a handoff depends on history that the brief and board references cannot adequately convey.

An explicit fork either delivers the requested transcript through one fixed fork point or reports why it could not do so. The caller decides whether to retry or issue a new cold-start request.

## User stories

1. As a user, I want my latest correction in the assignment so that a worker follows it even when older history says otherwise.
2. As a coordinator, I want to reuse the original worker for follow-up work so that its investigation and identity remain available.
3. As a verifier, I want a fresh session by default so that another worker's private assumptions do not influence my review.
4. As a coordinator, I want to branch a completed investigation so that two workers can test different hypotheses from the same evidence.
5. As a worker, I want to name myself or another member as the source for a helper so that I can delegate without transcribing a long investigation.
6. As a successor, I want to inherit a terminated worker's recorded attempts so that I can continue without restarting that worker.
7. As a caller, I want separate explanations for unavailable history and a session with no ended turn so that I can choose an appropriate recovery.
8. As a caller, I want the names of workers that started, failed, or were never attempted so that I can retry only missing assignments.

## Implementation decisions

### One contract for every source

Use the existing `swarm` add action. Omitting `fork` retains cold-start behavior. For an explicit source, apply the same rules to coordinator, self, and peer forks on every supported host. Preserve the [roster and ownership rules](../adr/0002-subagent-backing-and-peer-fork-fallback.md). The caller remains responsible for the new worker even when another member supplied the transcript.

Resolve the source and capture its fork point once at the start of the request. Copy the contiguous transcript through the latest recorded turn end, including failed and cancelled turns. Exclude all later events, including metadata between turns. Source and child advance independently. A fork transfers history only. Workspace selection, active jobs, and member identity remain separate.

The worker receives the copied history, fork notice, fork preamble, and its own assignment in that order. Put current requirements, ownership, and acceptance criteria in the public brief. Keep private transcript contents off the board. If the source history says five retries and the current turn changes the limit to two, the brief must say two.

### Outcomes visible to the caller

| Condition                                              | Required result                                                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Valid source and confirmed inheritance                 | Report the new worker and source. Deliver its assignment once.                                                            |
| Unknown member or unreadable history                   | Identify the source problem. Do not start the worker or publish its brief.                                                |
| Empty session, metadata only, or first turn still open | Explain that no turn has ended and offer a fresh request with a complete brief.                                           |
| Killed source                                          | Copy only through read-only access. If unavailable, return a source error. Preserve termination and the name reservation. |
| Host cannot honor the captured fork point              | Report failure without announcing inheritance or dispatching the assignment.                                              |

### Batch failures

Apply the same rule to numbered groups and individually assigned slices. Check the shared source before creating any member. All successful members receive the same prefix, even if the source ends another turn during creation.

On the first creation failure, stop the batch. Return a partial failure with disjoint lists of started, failed, and unattempted names and a reason for the failure. Preserve existing workers and their briefs. Release pending state and resources for the failed attempt. For example, if the second of three creations fails, the first worker stays active, the second is reported as failed, and the third remains unattempted.

## Testing decisions

Exercise the public add action through the existing swarm scenarios and host integration tests. Observe the tool result, board, roster, and child transcript. Test the same contract through the native and peer paths on both [supported hosts](../profile-matrix.md).

- Place a synthetic fact only in a closed source turn and a different fact only in its open turn. Verify the exact inherited prefix, notice order, and single assignment. A fresh control must lack both facts.
- Repeat with failed and cancelled turns. Append source events after capture and confirm that earlier children and later batch members retain the same prefix.
- Attempt each failure above. Verify the reported reason, absence of spurious briefs and pending members, and that the caller can request a cold start explicitly.
- Test a killed source with readable and unreadable history. Verify that neither attempt reactivates the original session.
- Fail one creation mid-batch and retry the outstanding work. Verify that the original successful worker receives no duplicate assignment.

The existing scripted private-fact scenario checks isolation. Add host-level checks because a simulated creation handle or a nonzero event count alone cannot demonstrate inheritance.

## Out of scope

Automatic fallback, copying an open turn, changing workspace modes, reviving killed members, and changing role permissions are outside this specification.

## Further notes

Both groups in the [scheduling policy evaluation](scheduling-policy-evaluation.md) must satisfy this contract before live comparisons begin.
