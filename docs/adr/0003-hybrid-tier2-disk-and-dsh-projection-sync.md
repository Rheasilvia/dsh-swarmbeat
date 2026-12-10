# ADR 0003: Hybrid Tier 2 Disk Authority and DSH Projection/Fetch Sync

- **Status**: Accepted
- **Date**: 2026-12-10

## Context

`dsh-agy-swarm` must maintain Tier 2 disk format parity (`board.jsonl`, 15-field `members.json`, external `runtime.json`) while delivering real-time updates to both Browser Web and Electron Desktop clients without modifying DeepSeek Harness core packages.

## Decisions

1. **Tier 2 Disk Authority**: Store per-root-session Swarm state under `$DSH_HOME/agy-swarm/<rootSessionId>/` (or `config.dataDir`) with `board.jsonl`, 15-field `members.json`, `runtime.json`, `workspaces/`, and `swarm_view/view.json` as the sole durable write authority.
2. **Lightweight Session Projection (`agySwarm`)**: Append compact state snapshots to the root Session via `appendPluginRecord` (`plugin:agy-swarm/state`) and register `ctx.sessionProjections` (`wire.summary: false`) so Web and Desktop UI react automatically via `useProjection('agySwarm')`.
3. **Cross-Platform Read-Only Transport (`ctx.connection.fetch`)**: Expose strictly read-only `GET` / `HEAD` / SSE routes under `/api/agy-swarm/*` through `ctx.connection.fetch.register` rather than `ctx.webServer` (Web-only) or out-of-tree Typert `@Remote` codegen.

## Consequences

- Browser Web and Electron Desktop share one authenticated read-only transport and reactive projection path.
- Existing `agy-swarm` disk auditability and Tier 2 parity invariants hold unchanged.
