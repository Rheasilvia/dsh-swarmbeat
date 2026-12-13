# 0008. Board sync store, shared wire schemas, and client test access

- Status: Accepted
- Date: 2026-12-10
- Deciders: `dsh-agy-swarm` maintainers

## Context

Sidebar synchronization was split between `SwarmSidebarBoardContainer` in `mount.ts` and `transport.ts`.

1. The `client-no-node-packages` rule kept the client from importing `SwarmProjectionSnapshotSchema` from `host/lib/projection.ts`. Thirteen unchecked `as` assertions remained across HTTP, SSE, the `agySwarm` projection, and `plugin:agy-swarm/state` events.
2. Sequential page loading delayed the first render. At the end, `setMessages(collected)` overwrote messages that had arrived through SSE. The initial `snapshot` frame triggered duplicate `graph` and `view` requests. HTTP errors disappeared silently and reconnection could leave gaps.
3. The unbounded module singleton `pendingBoardTabBySwarm` leaked between plugin instances and tests. Of six ways to open the board, only `SwarmRunPanel` requested a specific tab.
4. The `tests-through-entrypoints` rule in `.dependency-cruiser.cjs` and the limited `inject` and `apply` exports in `client/index.ts` left sidebar sync and `transport.ts` at zero test coverage.

## Decisions

### Share runtime schemas

Export Zod schemas for the `agySwarm` projection, decorated messages, graph snapshots, Overview, and `/api/agy-swarm/*` responses and SSE frames from `src/packages/protocol/index.ts`. Migrate the four imports of `protocol/view-schema.ts`, remove that forwarding module, and reuse the schemas in `host/lib/projection.ts`.

This adds a `zod` import to `protocol/index.ts`. The root package already depends on Zod and `tsdown.config.ts` treats it as a platform module, so both runtimes can validate the same contract without bundling another copy.

### Keep synchronization in memory per plugin instance

Use a bounded LRU cache with a configurable capacity of eight swarms by default. Evict inactive swarm data together with its `tabRequest`. Keep Board and Roster data out of `localStorage` as required by ADR-0003.

- Expose `getSnapshot`, `subscribe`, `requestTab`, `retry`, and `dispose`. React 19 consumers use `useBoardSync`. Subscriptions activate the store by reference count. Keep `getSnapshot` pure and its result stable under `Object.is`. Route all six entry points in `mount.ts` through this store.
- Keep `BoardTransport` narrow. `fetch(request, signal)` returns a discriminated result. `subscribeEvents(swarmId, observer)` forwards raw event names and string frames. The store parses SSE and validates payloads so production and in-memory transports exercise the same recovery paths.
- Render the first page immediately and merge later pages by `seq`. Track `contiguousSeq` separately from `syncedHead` to avoid loops over control records. Reject stale request generations and keep only the latest pending `pendingViewHead`. Skip redundant `graph` fetches when `messages.length > 0`.
- Track `BoardStreamHealth` separately. Catch up with `since` after reconnection, degrade gracefully on malformed frames, and rebuild the stream on manual retry.

### Provide an internal test entry point

Keep `src/packages/client/index.ts` and `src/client.ts` limited to `inject` and `apply`. Expose `src/packages/client/sync.ts` internally and omit it from `package.json` exports. The `tests-folder-is-private` rule keeps the in-memory transport in `src/packages/client/tests/` out of production `lib/`.

Have `SwarmBoardTab` consume a discriminated `syncState`. Use `createStaticBoardSyncState` in the playground to reproduce `loading`, `error`, `reconnecting`, and `degraded`.

## Consequences

The host and client share a runtime contract that exposes wire format drift through type checks and tests. Tests can exercise races, recovery, and eviction deterministically without global `fetch` or `EventSource` stubs. Persistent UI preferences belong in a separate store.
