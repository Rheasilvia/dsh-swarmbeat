# ADR 0002: Subagent Backing with Roster Authority and Peer-Fork Fallback

- **Status**: Accepted
- **Date**: 2026-12-10

## Context

`dsh-agy-swarm` needs named worker sessions that integrate natively with DeepSeek Harness subagent navigation and cold resume while preserving Antigravity Swarm naming (`^[a-z0-9][a-z0-9_-]{0,23}$`), `added_by` authorization, permanent `kill` locking, and arbitrary peer-to-peer conversation forking.

## Decisions

1. **Default Worker Runtime (`ctx.subagents`)**: Spawn workers via `ctx.subagents.startActivation({ provider: 'spawn', delivery: 'caller', ... })` using deterministic Antigravity-to-DSH name mapping (`_` to `-`, leading digits prefixed with `w-`, collision suffixes), and intercept `ctx.on('agent/created')` by reserved `childId` to attach role-scoped tools, system prompts, and `agent/turn-stopping` park guards.
2. **Roster as Swarm Authority**: `dsh-agy-swarm`'s Roster remains the sole authority for canonical Antigravity names, `added_by` ownership ACLs, and permanent name reservation after `kill`.
3. **Fork Strategy**: Parent-sourced forks prefer `ctx.subagents.startActivation({ provider: 'fork' })`, while peer-sourced forks fall back to `ctx.agents.create({ seed, parentSource, inheritedEventCount, meta: { isSeeded: true } })`, injecting `<fork_notice>` and the 329-byte fork preamble in native order.

## Consequences

- Workers inherit DSH right-sidebar live chat inspection (`dsh-resource://subagentchat/...`), Session panel subagent navigation, and cold resume without modifying DSH core.
- Antigravity names remain identical on `board.jsonl`, tools, and Swarm UI even when DSH normalizes child handles.
