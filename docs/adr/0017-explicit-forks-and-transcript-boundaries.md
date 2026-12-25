# 0017. Explicit forks and transcript boundaries

- **Status**: Accepted
- **Implementation**: Implemented
- **Date**: 2026-12-13
- **Extends**: [ADR-0002](0002-subagent-backing-and-peer-fork-fallback.md)

## Context

A caller may depend on a source member's investigation to assign work. A child session ID alone cannot establish that the child received that investigation. The native and peer paths in ADR-0002 must give callers the same guarantee.

Both supported DSH versions at the time of this decision (`0.2.2-rc.5` and `0.3.0-rc.1`) allow a native fork to start fresh when the source has no recorded turn end. On the peer path, [the adapter](../../src/host/adapter/spawn-strategies.ts) can mark a session as seeded without supplying any seed. DSH rejects that combination. A nonempty prefix containing only metadata can also pass a length check without conveying a turn. These differences make a successful creation or an event count an unreliable test of inheritance.

## Decision

Reuse a waiting worker for follow-up work. Start new workers with a self-contained brief by default. Request a fork when parallel investigation or a handoff requires history that a brief and board references cannot adequately convey.

On both supported DSH hosts (`0.2.2-rc.5` and `0.3.0-rc.1`), unify all explicit forks on exact seeded creation (`agents.create`), reserving native subagent activation (`provider: 'spawn'`) for cold starts. Verify delegated permissions on both hosts and fail closed (`fork_boundary_unsupported`) if an unbridgeable permission gap exists.

A successful explicit fork gives the new worker the source transcript through the most recent turn that ended before the request began. Include the entire prefix, even if the last turn ended in failure or cancellation, and exclude everything after that boundary. Normalize or repair any protocol-invalid tail left at a failed or cancelled `turn/end` (such as an unclosed `tool_call`) per DSH verification before child execution. Validate and append the **Brief** to the **Board** before dispatching the child's initial turn, and deliver `<fork_notice>`, **Fork Preamble**, and `@name brief` as one combined initial message so no orphan worker runs after brief rejection and no back-to-back user messages appear. One batch uses one source and one fork point, even if the source finishes another turn while new members start.

The brief carries new instructions from the open turn. If an earlier turn set a retry limit of five and the user changes it to two during dispatch, the brief must specify two. The copied history explains prior decisions. The brief defines the new assignment.

If the source is unavailable or no turn has ended, reject the request before starting work. Distinguish an unreadable or uninitialized (`starting`) source (`source_unavailable`) from a readable session with no history to inherit (`no_ended_turn`). Metadata alone does not establish a fork point. The caller can retry or submit a complete brief for a cold start. Extend read-only persistence access (`sessionPersistence.open(id, 'read')`, never `agents.resume`) to both `killed` and `stopped` sources, flush persistence during `kill` and `stopMember`, keep `killed` members terminated with reserved names, and use a dedicated inactive-source **Fork Preamble** that informs the successor the prior member has stopped or been killed and will not continue.

### Batch creation

Unify cold-start and explicit-fork `swarm add` semantics under atomic preflight checks and structured error responses (`{ ok: false, code, reason, ... }`) with six stable codes: `invalid_request`, `quota_exceeded`, `source_unavailable`, `no_ended_turn`, `fork_boundary_unsupported`, and `partial_failure`. Run all deterministic checks before creating any worker (all planned names, duplicates or reserved names, `liveWorkerCount + N <= maxLiveWorkers`, model, channel, brief validation, fork source, and **Fork Point**); if any preflight check fails, start zero workers. If runtime creation fails partway through, return `partial_failure` with disjoint `started`, `failed`, and `unattempted` lists, clean up failed pending allocations, and—when `started.length > 0`—still publish state projection and trigger the **Coordinator**'s first-turn board-tool unlock (`mark_unlock_pending`) so active workers never deadlock an un-unlocked coordinator.

## Consequences

An explicit fork can fail even when a fresh worker could start. This lets the caller decide whether the task can proceed without the requested history. Neither creation path may announce inherited context until it has established the requested prefix.

A coordinator dispatching during the first turn of a new session has no prior turn to share. A coordinator reopening an existing session may have a usable history. The session history determines the boundary in both cases.

The [implementation specification](../specs/explicit-forks.md) defines observable outcomes for single and batch requests. Historical Harbor evaluation plans are archived in Git history and recorded as retired in [ADR-0018](0018-harbor-evaluation-architecture-and-adoption-gates.md).
