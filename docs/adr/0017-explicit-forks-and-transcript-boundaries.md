# 0017. Explicit forks and transcript boundaries

- **Status**: Accepted
- **Implementation**: Pending
- **Date**: 2026-12-13
- **Extends**: [ADR-0002](0002-subagent-backing-and-peer-fork-fallback.md)

## Context

A caller may depend on a source member's investigation to assign work. A child session ID alone cannot establish that the child received that investigation. The native and peer paths in ADR-0002 must give callers the same guarantee.

Both supported DSH versions at the time of this decision (`0.2.2-rc.5` and `0.3.0-rc.1`) allow a native fork to start fresh when the source has no recorded turn end. On the peer path, [the adapter](../../src/host/adapter/spawn-strategies.ts) can mark a session as seeded without supplying any seed. DSH rejects that combination. A nonempty prefix containing only metadata can also pass a length check without conveying a turn. These differences make a successful creation or an event count an unreliable test of inheritance.

## Decision

Reuse a waiting worker for follow-up work. Start new workers with a self-contained brief by default. Request a fork when parallel investigation or a handoff requires history that a brief and board references cannot adequately convey.

A successful explicit fork gives the new worker the source transcript through the most recent turn that ended before the request began. Include the entire prefix, even if the last turn ended in failure or cancellation. Exclude everything after that boundary. One batch uses one source and one fork point, even if the source finishes another turn while new members start.

The brief carries new instructions from the open turn. If an earlier turn set a retry limit of five and the user changes it to two during dispatch, the brief must specify two. The copied history explains prior decisions. The brief defines the new assignment.

If the source is unavailable or no turn has ended, reject the request before starting work. Distinguish an unreadable source from a readable session with no history to inherit. Metadata alone does not establish a fork point. The caller can retry or submit a complete brief for a cold start. A successor may copy a killed member's transcript only through read-only access. Keep the original member terminated and its name reserved.

### Batch creation

Check the source and capture the common fork point before creating the first worker. If either step fails, start no workers. If creation fails partway through, stop adding members. Keep workers that have already started and report three lists by name, covering workers that started, the failed request, and requests never attempted. This prevents a retry from duplicating active work.

## Consequences

An explicit fork can fail even when a fresh worker could start. This lets the caller decide whether the task can proceed without the requested history. Neither creation path may announce inherited context until it has established the requested prefix.

A coordinator dispatching during the first turn of a new session has no prior turn to share. A coordinator reopening an existing session may have a usable history. The session history determines the boundary in both cases.

The [implementation specification](../specs/explicit-forks.md) defines observable outcomes for single and batch requests. The [evaluation plan](../fork-evaluation.md) separates checks of this contract from comparisons of scheduling guidance.
