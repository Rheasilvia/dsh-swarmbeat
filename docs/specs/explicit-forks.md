# Reliable context handoff for swarm workers

Status: implemented

Design approved in [ADR-0017](../adr/0017-explicit-forks-and-transcript-boundaries.md) (amended by [ADR-0022](../adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md) and [protocol-calibration-285mb.md](protocol-calibration-285mb.md) for default workspace cloning and `<fork_notice>`). Implemented on `dev/fork-and-harbor-eval` and calibrated on `dev/protocol-calibration-285mb`.

The [local Harbor controls](../harbor-evaluation.md#verify-history-separately) reproduced a false first-turn inheritance notice on both supported hosts. On the same hosts a coordinator fork after an ended turn inherited the exact captured events, while a cold start excluded them.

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

Resolve the source and capture its fork point once at the start of the request. Copy the contiguous transcript through the latest recorded turn end, including failed and cancelled turns. Exclude all later events, including metadata between turns. Source and child advance independently. Active subagents (`ctx.subagents`), background jobs (`ctx.jobs`), and member identity remain separate. By default (workspace-fork amendment per [ADR-0022](../adr/0022-native-protocol-calibration-and-dsh-host-boundaries.md)), when `fork` omits `workspace` and the source owns `share` or `branch` workspaces, non-auxiliary children clone every source `share`/`branch` workspace with uncommitted working-tree and staged edits preserved (naming additional workspaces `<memberName>-<index + 1>`) and roll back all newly cloned workspaces atomically on failure; passing `workspace: "inherit"` explicitly bypasses workspace cloning and attaches the root workspace. When the source owns only `inherit` workspaces (or the child is an auxiliary `monitor`/`narrator` without an explicit `workspace`), workspace selection follows the configured mode as usual. Use an active-source **Fork Preamble** when the source remains live, and a dedicated inactive-source **Fork Preamble** when the source is `killed` or `stopped` so the successor knows the prior member has stopped or been terminated and will not continue.

Validate the brief and append it to the **Board** before dispatching the child's initial turn so a rejected brief never leaves an orphan worker running. The worker receives the copied history followed by one combined initial message containing `<fork_notice>` (identifying the source session, non-inherited subagents and background jobs, and the child's active writable workspace path), **Fork Preamble**, and its `@name` assignment in that order (avoiding back-to-back user messages). Put current requirements, ownership, and acceptance criteria in the public brief. Keep private transcript contents off the board. If the source history says five retries and the current turn changes the limit to two, the brief must say two.

### DSH constraints on the fork point

Capture the live source ID and exclusive log offset before the first asynchronous lookup in the add request. The [current add path](../../src/host/swarm/orchestrator/worker-spawn.ts) lists models first. Select the last `turn/end` strictly below that offset. The prefix length is its sequence number plus one. The [current helper](../../src/host/adapter/helpers.ts) can include metadata before an open turn even when no turn has ended. Return `no_ended_turn` in that case. Read and validate one immutable prefix for all children.

The [native path](../../src/host/adapter/spawn-strategies.ts) delegates history selection to DSH. Neither the [0.2.2-rc.5 provider](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/subagent/subagent-fork-in-process/src/index.ts#L39-L78) nor the [0.3.0-rc.1 manager](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/subagent/subagent/src/manager.ts#L369-L406) locks an externally captured cut point (`0.3.0-rc.1` [creates a fresh child when no turn has ended](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/subagent/subagent/src/manager.ts#L1013-L1069)), and separate activations cannot guarantee a common cut. Therefore, unify all explicit forks on both supported DSH hosts on exact seeded creation (`agents.create`), reserving native subagent activation (`provider: 'spawn'`) for cold starts. Verify delegated permissions on both hosts and fail closed with `fork_boundary_unsupported` if an unbridgeable permission gap exists. The [older creation interface](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/core/agent/src/index.ts#L66-L96) accepts `seed` and `inheritedEventCount` with `meta.isSeeded`. The [newer interface](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/core/agent/src/index.ts#L81-L108) also declares `parentSource.endSeq` as an exclusive persisted prefix length. Keep version-specific behavior inside the DSH adapter.

When truncating at a failed or cancelled `turn/end`, normalize or repair any protocol-invalid event tail (such as an unclosed `tool_call` lacking a tool result) per DSH host verification before child execution so downstream LLM APIs never reject the inherited transcript. When an explicit fork creation fails or rolls back, release pending roster rows, allocated subagent names, isolated workspaces, and `knownChildSessions` tracking cleanly.

For terminated (`killed`) and paused/closed (`stopped`) sources, never use `agents.resume` to inspect history; flush persistence during `kill` and `stopMember` so the latest completed turns are durable on disk. Reject uninitialized (`starting`) sources lacking a `dsh_session_id` with `source_unavailable`. Both [older](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/packages/session/session-persistence/src/index.ts#L174) and [newer](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/session/session-persistence/src/index.ts#L197) hosts expose `sessionPersistence.open(id, 'read')` when the backend is mounted. Read the [stored events](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/session/session-persistence/src/handle.ts#L45-L83) and close the handle on every path. Exclude any [in-memory repair events](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.1/packages/session-query/session-query/src/observation.ts#L17-L44) supplied by higher-level readers. Fail explicitly with `source_unavailable` if a stable, complete read cannot be established.

### Outcomes visible to the caller

Unify cold-start and explicit-fork `swarm add` errors under structured `{ ok: false, code, reason, ... }` JSON responses with six stable codes: `invalid_request`, `quota_exceeded`, `source_unavailable`, `no_ended_turn`, `fork_boundary_unsupported` (atomic preflight rejections; zero workers started), and `partial_failure` (runtime creation failure with disjoint `started`, `failed`, and `unattempted` lists).

| Condition                                                       | Code / Required result                                                                                                                                                                                                             |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid source and confirmed inheritance                          | `ok: true`. Report the new worker and source. Deliver its combined assignment once.                                                                                                                                                |
| Invalid names, duplicates/reserved, bad brief, channel or model | `invalid_request`. Atomic preflight rejection before creating any worker or writing to the board.                                                                                                                                  |
| `liveWorkerCount + N > maxLiveWorkers`                          | `quota_exceeded`. Atomic preflight rejection before creating any worker.                                                                                                                                                           |
| Unknown, `starting`, or unreadable member history               | `source_unavailable`. Identify the source problem. Do not start any worker or publish briefs.                                                                                                                                      |
| Empty session, metadata only, or first turn still open          | `no_ended_turn`. Explain that no turn has ended and offer a fresh request with a complete brief.                                                                                                                                   |
| `killed` or `stopped` source                                    | Copy only through read-only persistence (`inactive-source` preamble). If unavailable, return `source_unavailable`. Preserve `killed` state/name.                                                                                   |
| Host cannot honor the captured fork point or permissions        | `fork_boundary_unsupported`. Report failure without announcing inheritance or dispatching any assignment.                                                                                                                          |
| Cloning source `share`/`branch` workspace fails                 | Clean up every newly cloned workspace for that child via atomic rollback and fail with `failed to fork every workspace for "<source>"; add it with workspace inherit instead` (`partial_failure` in batches with started members). |

### Batch failures

Apply the same atomic preflight rule to numbered groups (`n`) and individually assigned slices (`tasks`) for both cold starts and explicit forks. Validate every planned name, duplicate/reserved name, `liveWorkerCount + N <= maxLiveWorkers`, model, channel, brief, and (when forked) the shared source and fork point before creating any member. All successful forked members receive the same immutable prefix, even if the source ends another turn during creation.

On the first runtime creation failure, stop the batch and return `{ ok: false, code: 'partial_failure', reason, started, failed, unattempted }` with disjoint name lists. Preserve existing `started` workers and their briefs, and release pending roster, subagent-name, session-tracking, and workspace resources for the `failed` attempt. Whenever `started.length > 0`, still publish the updated state projection (`emitStateChanged`) and trigger the **Coordinator**'s first-turn board-tool unlock (`mark_unlock_pending`) so active workers never deadlock an un-unlocked coordinator. For example, if the second of three creations fails, the first worker stays active, the coordinator unlocks on turn end, the second is reported in `failed`, and the third remains in `unattempted`.

## Testing decisions

Exercise the public `swarm` add action through the existing swarm scenarios and host integration tests. Observe the structured tool result, board, roster, state projection, and child transcript. Verify exact seeded inheritance across coordinator, self, peer, `stopped`, and `killed` sources on both [supported hosts](../profile-matrix.md), reserving native `spawn` checks for cold starts.

- Place a synthetic fact only in a closed source turn and a different fact only in its open turn. Verify the exact inherited prefix, single combined initial message (`<fork_notice>`, active **Fork Preamble**, `@name brief`), and single assignment. A fresh control must lack both facts.
- Repeat with failed and cancelled turns, including a boundary leaving an unclosed `tool_call` or interrupted tool tail, and end another turn while model selection is pending and between child creations. Verify a protocol-valid transcript and the same exact prefix for every child.
- Verify preflight rejections (`invalid_request` for invalid name/brief/channel/model, `quota_exceeded` when `liveWorkerCount + N > maxLiveWorkers`, `source_unavailable` for unknown/`starting`/unreadable sources, `no_ended_turn` for empty/metadata-only/open first turn, and `fork_boundary_unsupported` when permissions or cut cannot be honored): verify zero started workers, zero board writes, and clean rollback of allocated names/tracking.
- Test `killed` and `stopped` sources (including `kill` immediately followed by fork to verify persistence flush) with readable and unreadable history, plus a persisted open tail containing a synthetic repair in the read projection. Verify inactive-source **Fork Preamble** wording, and that neither attempt reactivates the original session or treats the repair as an ended turn.
- Fail one creation mid-batch (`partial_failure`) on the coordinator's initial turn and retry only `unattempted` work: verify disjoint `started`/`failed`/`unattempted` lists, `emitStateChanged`, coordinator `mark_unlock_pending` board-tool unlock, and zero duplicate assignments to `started` workers.
- Fork from sources owning `share` and `branch` workspaces with uncommitted edits: verify default workspace cloning with preserved edits, atomic rollback when a clone fails mid-way, and explicit `workspace: "inherit"` attaching the root workspace without cloning.

The existing scripted private-fact scenario checks isolation. Add host-level checks because a simulated creation handle or a nonzero event count alone cannot demonstrate inheritance.

## Out of scope

Automatic fallback (to cold start or to the root workspace on clone failure), copying an open turn, mutating an existing member's workspace mode, reviving killed members, and changing role permissions are outside this specification.

## Further notes

Every selected build must satisfy this contract on each evaluated host before a live [scheduling policy comparison](scheduling-policy-evaluation.md) begins. Offline [runner checks](harbor-evaluation-infrastructure.md) can proceed independently.
