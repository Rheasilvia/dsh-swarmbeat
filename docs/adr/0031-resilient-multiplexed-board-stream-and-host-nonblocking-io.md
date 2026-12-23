# 0031. Resilient multiplexed board stream and host non-blocking I/O

- **Status**: Accepted
- **Implementation**: Implemented
- **Date**: 2026-12-23
- **Amends**: [ADR-0008](0008-client-board-sync-store-and-protocol-wire-schemas.md), [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md)

## Context

Desktop and Web users reported frequent **Board** stream reconnect banners during normal multi-agent runs, especially on long-running sessions. Investigation against the DSH Desktop runtime (without modifying upstream DSH code) established one primary trigger and several compounding defects across the **Read-only connection bridge** and Host runtime:

1. **Desktop 5-minute silent-stream abort**: DSH Desktop renders under `dsh-app://app/` and forwards `/api/agy-swarm/events` through Electron's `protocol.handle('dsh-app', ...)` using Node's global `fetch` (undici `7.30.2` on Node `24.22.3`), which enforces a default `300,000 ms` (5-minute) `bodyTimeout`. Because SwarmBeat emits zero bytes on `/api/agy-swarm/events` during quiet worker intervals—for example, a live 74-minute 3D session contained five silent stretches exceeding 5 minutes, up to 21.6 minutes—Electron aborts the response body every ~5 minutes and triggers the client reconnect banner. Reverse proxies with 60-second idle timeouts terminate silent streams even sooner.
2. **Native `EventSource` dead-ends and missing resume headers**: The browser `EventSource` API enters a permanent `CLOSED` state on non-200 responses, exposes no HTTP status code or `Retry-After` header, cannot attach custom `Last-Event-ID` headers on manual recreate, and hides internal reconnect timers.
3. **Sync state-machine deadlocks and missing HTTP timeouts**: An initial `full_load_error` followed by `stream_open` arriving from `connecting` leaves the UI stranded on error while holding an open stream. Unbounded HTTP `fetch` requests deadlock `isCatchingUp`, `isPaginating`, and `inFlightViewHead`, and `catch_up_error` drops queued catch-up requests.
4. **HTTP/1.1 6-connection-per-origin contention**: Separate SSE streams per tab and per swarm, **Settled Swarms** keeping live streams open, 24-way concurrent **Swarm Stage** HTML sibling asset fetches, and unbounded per-member projection refreshes compete for Chromium's 6-slot HTTP/1.1 origin pool—risking starvation of DSH `POST /api/*` RPCs.
5. **Host lifecycle leaks and main-thread stalls**: Disposing a `Board`, root session, or HTTP route does not actively close open SSE streams. Synchronous workspace copy/git/delete operations and baseline directory walks freeze the Node event loop on large repositories. A single agent `read_board` call triggers `markRead` and `markSeen` separately, causing four synchronous atomic disk writes and two full snapshot broadcasts.
6. **Constraint**: Upstream `deepseek-harness` code cannot be modified; all fixes must ship cleanly inside `dsh-swarmbeat` within supported plugin boundaries and without degrading other plugins or external devices sharing the DSH host.

## Decisions

### 1. Reuse DSH `connection.fetch` (Host) and passive `ctx.connection` (Client)

- Host routes remain on carrier-neutral `connection.fetch.register` (`/api/agy-swarm/events`), reusing DSH's Host/Origin trust checks, peer authentication, HTTP/Desktop/Worker forwarding, and response backpressure handling. Never hijack DSH's singleton `/api/remote-stream` WebSocket and never register a private WebSocket upgrade route.
- Client code passively observes `ctx.connection` (`state`, `generation`, and `connection/reset`) solely via `import type` plus Cordis `ctx.inject(['connection'], ...)`, guarding `typeof ctx.on === 'function'` for minimal test contexts. Track `connection.generation.getSnapshot()?.id` so initial cold-start establishment does not interrupt a healthy stream; trigger immediate backoff reset and reconnect only when generation IDs advance or a session is already `reconnecting`/`error`.
- SwarmBeat **never** calls `ctx.connection.reconnect()`, guaranteeing that **Board** stream recovery cannot disturb DSH's main connection, sibling plugins, or other connected devices.

### 2. Replace client native `EventSource` with `fetch` + `ReadableStream` SSE

- _Amends [ADR-0008](0008-client-board-sync-store-and-protocol-wire-schemas.md)_: Replace the client transport's native `EventSource` subscription with a lightweight `fetch` + `ReadableStream` SSE parser backed by the shared `fetchImpl` seam.
- Gain direct access to HTTP status codes and `Retry-After` headers without extra racy `HEAD` probes, native `Last-Event-ID` request header support on every reconnect, byte-level activity observation on SSE `: keepalive` comments, deterministic `AbortController` teardown, and explicit EOF vs transport-error handling.
- Resolve both Board API URLs and **Swarm Stage** content URLs against `document.baseURI` (preserving explicit `basePath` overrides) so subpath reverse-proxy deployments work consistently.
- Upgrade SwarmBeat's Electron Desktop E2E harness to capture streamed `/api/agy-swarm/events` frames directly from the response stream rather than relying solely on Chromium's `Network.eventSourceMessageReceived` event.

### 3. Unified multiplexed SSE protocol (`?swarmIds=...`) with Host `?swarmId=` compatibility

- Clients always open at most one origin-wide **Multiplexed Board Stream** using `/api/agy-swarm/events?swarmIds=<id1,id2,...>`, whether tracking 1 or N active swarms (isomorphic framing eliminates 1-to-N mode-switch edge cases). Debounce active-set transitions by ~80 ms to coalesce rapid mount/unmount churn.
- Multiplexed frames carry `swarmId` so the client demultiplexes updates into per-swarm sessions. Resume cursors travel exclusively in the standard `Last-Event-ID` request header (no `?afterSeq=` query parameter) as comma-separated `<swarmId>:<seq>` vector entries.
- Host retains single-swarm `?swarmId=<id>` with legacy un-enveloped frames and scalar `Last-Event-ID: <seq>` parsing for backwards compatibility with existing tests and external callers.
- On resume, the Host replays missed messages inline only within bounded limits (`<= 200` messages and `<= 1 MiB` per swarm); larger gaps emit the latest `snapshot` so the client performs paginated HTTP catch-up.

### 4. Keepalive, watchdog, timeouts, backoff, and state-machine hardening

- A shared `.unref()` Host timer emits SSE comment heartbeats (`: keepalive\n\n`) every `20s` across all active streams. Event responses include `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` to disable proxy/compression buffering.
- Client enforces a `60s` (3× heartbeat) byte-level stream watchdog, a `15s` per-request HTTP `fetch` timeout implemented with explicit `setTimeout` + `AbortController` (compatible with fake timers), and jittered exponential backoff (`500 ms` base doubling to `15 s` cap, 50–100% jitter, honoring `Retry-After`).
- Terminal `401`/`403` responses and initial `404` responses (when no ready board state exists) pause automatic retries until a DSH `connection/reset` event or manual retry.
- Browser `offline` and DSH `disconnected` states pause retry storms; `online` and `visibilitychange` (becoming visible) probe immediately when more than one heartbeat interval (`20s`) has elapsed since the last received bytes.
- Fix client state-machine defects: any `stream_open` while `publicState.status === 'error'` triggers a fresh full load (whether coming from `connecting` or `reconnecting`), `catch_up_error` preserves and retries `catchUpQueued` with backoff instead of dropping it, and `page_error` avoids leaving pagination permanently stuck without recovery.

### 5. HTTP/1.1 connection-pool containment and cross-tab sharing

- **Settled Swarms** (`finished === true && counts.working === 0`) hold zero SSE connections and load via one-shot HTTP fetches. The sidebar automatically upgrades a **Settled Swarm** back to the live **Multiplexed Board Stream** if the `agySwarm` **Session Projection** reports **Reopen** (`finished: false`).
- Cross-tab `BroadcastChannel` leader-follower election collapses N same-origin tabs down to 1 **Multiplexed Board Stream** (falling back transparently to direct streaming where `BroadcastChannel` is unavailable).
- Smooth HTTP burst concurrency: reduce **Swarm Stage** HTML sibling asset loading from `24`-way parallel fetches to concurrency `3`, cap member token-usage `refreshProjections` RPC concurrency at `2`, stagger initial full-load requests so startup does not monopolize the origin pool, and skip redundant 3-GET catch-up calls on reconnect when `Last-Event-ID` and opening `snapshot` confirm no gap and no stream degradation.
- Add configurable `lingerMs` to the **Board Sync Store** (`3–5 s` in production to absorb quick tab switches; `0` default in tests; evicted immediately when LRU capacity requires space).

### 6. Host bounded-memory backpressure, stream teardown, and non-blocking I/O

- When `controller.desiredSize <= 0`, the Host keeps the connection open rather than force-closing slow external devices: it drops heartbeats, coalesces pending `snapshot` and `stage` updates to the latest 1 per swarm, and—if per-swarm queued message lag exceeds `200` messages while stalled—logs `ctx.logger.warn` and collapses that swarm's pending queue to a single latest `snapshot` so the client catches up via HTTP once drained. Host memory stays O(1) bounded per stream.
- Actively close subscribed SSE streams on `Board.close()`, root session disposal, and HTTP route disposal. Coalesce same-tick `onChange` snapshot broadcasts via `queueMicrotask`.
- Convert synchronous heavy Host I/O (`WorkspaceManager` copy, git, and delete operations plus `stage-watch-scan` baseline directory walks) to async non-blocking APIs so large repositories cannot freeze the HTTP/WebSocket event loop.
- Combine `BoardRoster.markRead` and `markSeen` into a single atomic persistence write and a single `onChange` broadcast per agent `read_board` call.

### 7. UX grace window and observability

- Apply a `2 s` display grace window before showing the transient `reconnecting` banner in the **Board** header so sub-2-second blips recover silently; render `error`, `degraded`, and terminal `401`/`403`/`404` states immediately.
- Add zero new client `console.warn` / `console.log` diagnostics to preserve bundle size; report Host backpressure lag collapse and abnormal stream teardown via `ctx.logger.warn` only.

### 8. Client bundle budget amendment

- _Amends [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md)_: Increase the `lib/client.js` bundle budget by `+18 KB` raw headroom (from `482,000 B` to `500,000 B` raw, and proportional gzip budget from `134,500 B` to `140,500 B`) and proportionally increase the packed npm tarball cap from `256,000 B` to `272,000 B` (the v0.2.2 baseline tarball was already `~255.4 KB`, leaving only ~550 B of headroom). This accommodates the Host SSE/async I/O improvements, custom SSE parser, multiplexed stream coordinator, `BroadcastChannel` leader-follower layer, and DSH connection bridge with future extensibility margin.
- Measured final build sizes: `lib/client.js` `498,254 B` raw / `138,907 B` gzip (level 9), `lib/index.js` `275,039 B` raw / `79,222 B` gzip, `lib/commands.js` `1,720 B` raw / `837 B` gzip, `lib/tools.js` `167 B` raw / `148 B` gzip, `lib/types/index.d.ts` `41,956 B` raw / `8,291 B` gzip, `lib/prompts.br` `10,892 B`, and packed tarball `dsh-swarmbeat-0.2.2.tgz` `264,873 B`.

## Considered Options

- **Reusing DSH `/api/remote-stream` WebSocket (`dsh-api-gateway`)**: Rejected because `dsh-api-gateway` and `dsh-typert-protocol` are outside plugin `peerDependencies`/`PLATFORM_MODULES`, the remote event source is core-exclusive, and sharing its single outbox backpressure gate and 4-second Ping termination window would allow slow external devices or bursty **Board** traffic to knock down core chat, approvals, sibling plugins, and other devices.
- **Private `ctx.webServer.registerUpgrade` WebSocket**: Rejected because `dsh-host-webserver` and `ws` sit outside `peerDependencies`/`HOST_EXTERNALS`, break non-socket DSH carriers (WebWorker tunnel and in-process mocks), break the read-only `GET`/`HEAD` HTTP contract, and encounter proxy upgrade friction on external networks.
- **Retaining native `EventSource` + `HEAD` status probe + `?afterSeq=` query param**: Rejected because native `EventSource` cannot attach `Last-Event-ID` headers on manual recreate, forces racy extra `HEAD` round-trips for HTTP status classification, cannot detect `: keepalive` comment heartbeats, and retains opaque Chromium auto-reconnect races.
- **Expanding `agySwarm` Session Projection with Swarm Stage summary**: Rejected because composer **Prompt Suggestions** still require `messages`, `overview`, and `stage`, and active-session slots already share one reference-counted stream.
- **Dual client wire modes (`?swarmId=` for 1 vs `?swarmIds=` for >= 2)**: Rejected in favor of one isomorphic `?swarmIds=` client protocol (still `<= 1` connection at all times) to eliminate mode-switch edge cases and save client bundle bytes while keeping `?swarmId=` compatibility on the Host.
- **Force-closing stalled SSE streams on backpressure**: Rejected in favor of heartbeat drops, snapshot/stage coalescing, and lag-to-snapshot collapse so slow external devices stay connected without churn storms while Host memory remains bounded.

## Consequences

- Quiet **Board** sessions on DSH Desktop and behind 60-second reverse proxies remain continuously alive with zero periodic 5-minute or 60-second reconnect banners.
- Regardless of how many tabs or active swarms a user opens, SwarmBeat holds at most one SSE connection per browser origin, leaving the remaining HTTP/1.1 slots clear for DSH RPCs and sibling plugins.
- Slow external devices remain isolated to their own HTTP response stream with O(1) bounded Host memory and zero impact on DSH's core WebSocket or other clients.
- Existing single-swarm `?swarmId=` Host callers and tests continue working unchanged, while new specification work proceeds in [docs/specs/resilient-board-stream.md](../specs/resilient-board-stream.md).
- `lib/client.js` budget increases to `500,000 B` raw / `140,500 B` gzip, the packed tarball cap aligns proportionally to `272,000 B`, and Desktop E2E stream verification shifts from `Network.eventSourceMessageReceived` to streamed `/api/agy-swarm/events` response capture.
