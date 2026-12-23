# Resilient Multiplexed Board Stream and Host Non-Blocking I/O

Status: ready-for-agent

Design decisions recorded in [ADR-0031](../adr/0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md) (amending [ADR-0008](../adr/0008-client-board-sync-store-and-protocol-wire-schemas.md) and [ADR-0025](../adr/0025-css-modules-bundle-and-ci-optimization.md), aligned with [ADR-0030](../adr/0030-post-finish-swarm-isolation-and-member-resume-guard.md)).

## Problem Statement

Users running SwarmBeat in DSH Desktop and Web frequently see the **Board** top banner reporting that the live stream disconnected and is reconnecting, even when agents are running normally with zero model or network failures.

In DSH Desktop, the application forwards `/api/agy-swarm/events` through Node's global HTTP client, which enforces a 5-minute body idle timeout. Whenever workers run quietly without posting to the **Board** for 5 minutes or more—common during long renders, builds, or deep investigations—the stream sends zero bytes, Desktop aborts it, and the reconnect banner flashes repeatedly. Behind reverse proxies with 60-second idle timeouts, disconnects occur even faster.

Beyond silent timeouts, several compounding issues make reconnection fragile and noisy:

- Native browser `EventSource` silently dies on non-200 responses, hides HTTP status codes and retry hints, and cannot send standard `Last-Event-ID` resume headers when recreated.
- If the initial load fails before the event stream opens, the client stays permanently stuck on the error screen while holding an open stream.
- Unbounded HTTP requests can hang indefinitely and deadlock catch-up and pagination; failed catch-ups drop queued follow-up refreshes.
- Multiple tabs, multiple active swarms, **Settled Swarms** keeping live streams open, 24-way parallel HTML preview asset fetches, and unbounded per-member usage refreshes contend for HTTP/1.1's 6-connection-per-origin limit, risking starvation of DSH RPC requests.
- Slow external devices can trigger unbounded in-memory queuing on the Host; closing a **Board**, root session, or route leaks active streams; synchronous Host workspace copy, git, delete, and baseline scan operations freeze the Node event loop; and agent board reads trigger redundant atomic writes and snapshot broadcasts.
- Sub-second blips flash the reconnect banner immediately, and root-relative URLs fail under subpath reverse proxies.

## Solution

Replace the fragile per-swarm native `EventSource` setup with a single, resilient, origin-wide **Multiplexed Board Stream** built strictly on DSH's official plugin boundaries—with zero upstream DSH edits and zero blast radius on DSH's core connection, sibling plugins, or other devices:

- **Never go silent and never leak**: The Host sends lightweight comment heartbeats every 20 seconds with anti-buffering headers, coalesces same-tick snapshot broadcasts, bounds per-stream memory under backpressure without force-closing slow devices, and tears down streams cleanly on close or disposal.
- **Deterministic client transport and state recovery**: The client streams events over `fetch` and `ReadableStream` with a 60-second byte-level watchdog, 15-second HTTP timeouts, jittered exponential backoff honoring `Retry-After`, standard `Last-Event-ID` vector resume, terminal `401`/`403`/initial-`404` pause, passive DSH connection-generation coordination, and fixes for every initial-error, pagination, and queued catch-up deadlock.
- **Strict HTTP/1.1 pool discipline**: One multiplexed stream per origin serves 1 or N active swarms, `BroadcastChannel` shares that stream across tabs, **Settled Swarms** hold zero live streams until **Reopen** appears via the `agySwarm` **Session Projection**, bursty asset and usage fetches are concurrency-bounded, reconnects skip redundant catch-up GETs when already up to date, and a short linger window absorbs fast tab switches.
- **Non-blocking Host and calm UX**: Heavy Host workspace and baseline scan operations run asynchronously, agent board reads persist and broadcast once instead of twice, transient reconnects stay invisible for 2 seconds, and URLs resolve relative to the document base.

## User Stories

1. As a DSH Desktop user running a long silent worker task (such as a 20-minute 3D render or build), I want the **Board** stream to stay connected past 5 minutes of quiet activity so that no false reconnect banner interrupts my session.
2. As a DSH Web user behind a reverse proxy with a 60-second idle timeout or response compression, I want anti-buffering headers and regular keepalive bytes so that the proxy never buffers or prematurely terminates my stream.
3. As a user with multiple active swarms open in one window, I want all active swarms multiplexed onto a single live stream so that HTTP/1.1 connection slots remain available for DSH chat and tools.
4. As a user opening the same DSH origin across multiple browser tabs, I want one leader tab to own the live stream and share frames with follower tabs via `BroadcastChannel` so that extra tabs consume zero additional SSE slots.
5. As a user whose browser or test environment lacks `BroadcastChannel`, I want the client to fall back transparently to a direct stream with no user-visible errors.
6. As a user when the leader tab closes or crashes, I want a surviving follower tab to take over leadership and resume seamlessly from its known cursors without losing **Board** messages.
7. As a user browsing historical **Settled Swarms**, I want them to load via one-shot HTTP requests with zero persistent SSE connections so that old sessions never consume connection slots.
8. As a user who **Reopens** a **Settled Swarm** via `/swarmit`, I want the sidebar observing the `agySwarm` **Session Projection** to automatically upgrade that swarm back onto the live **Multiplexed Board Stream** and catch up without a manual reload.
9. As a user on a slow or mobile external device, I want backpressure on my device's stream to stay isolated to my connection without disrupting DSH's main WebSocket, other plugins, or other users' devices, and without triggering a Host disconnect loop.
10. As a host operator serving slow external clients, I want stalled streams to drop heartbeats, coalesce stale snapshots and stage updates, and collapse excessive message lag into a single latest snapshot with a warning log so that Host memory remains strictly bounded.
11. As a user whose Host restarts or returns a transient `5xx` error, I want the client to retry automatically with jittered exponential backoff (respecting `Retry-After`) and resume missed messages cleanly via the standard `Last-Event-ID` header.
12. As a user whose session credentials expire (`401`/`403`) or who opens a nonexistent board (`404` on initial load), I want automatic retry loops to pause immediately and present a clear error state until DSH reconnects or I trigger manual retry.
13. As a user experiencing a brief network glitch shorter than 2 seconds, I want the **Board** to recover silently without flashing the reconnecting banner.
14. As a user experiencing a sustained outage longer than 2 seconds, I want the reconnecting banner to appear promptly with a manual retry button, while fatal errors and malformed-stream degradation always appear immediately.
15. As a user whose initial board HTTP fetch fails briefly while the event stream finishes opening right after, I want the client to automatically trigger a fresh full load rather than staying stuck on the error screen.
16. As a user experiencing a stalled HTTP snapshot, message, view, or stage fetch, I want a 15-second timeout to abort the request so that catch-up and pagination never deadlock permanently.
17. As a user whose catch-up request fails while another catch-up is already queued from a reconnect, I want the queued catch-up to be retried with backoff rather than silently dropped.
18. As a user opening a rich HTML **Stage Artifact** with dozens of sibling assets, I want asset fetches capped at low concurrency so that opening the preview never starves the live stream or DSH RPC calls.
19. As a user viewing the Overview tab of a swarm with many **Workers**, I want per-member token usage projection refreshes bounded in concurrency so that opening Overview does not saturate the origin connection pool.
20. As a user rapidly switching between sidebar tabs, I want a short stream linger window so that bouncing away and back avoids unnecessary stream teardown and reconnect churn.
21. As a user reconnecting after a transient drop when no messages were missed and the stream is healthy, I want the client to reuse the opening snapshot and `Last-Event-ID` replay without firing three redundant catch-up GET requests.
22. As a user putting my laptop to sleep or disconnecting from Wi-Fi, I want retries to pause while offline or while DSH is disconnected, and to probe immediately when connectivity returns, DSH establishes a new connection generation, or the tab becomes visible after more than one heartbeat interval of silence.
23. As a DSH Web user on a fresh page load, I want DSH's initial cold-start `connection/reset` event not to tear down a healthy **Multiplexed Board Stream** that just connected.
24. As a user running SwarmBeat on a subpath behind a reverse proxy, I want both **Board** API calls and **Swarm Stage** asset requests to resolve relative to the document base URL.
25. As a user running swarms inside a large Git repository, I want workspace copy, git, delete, and baseline file scans to run asynchronously so that creating or cleaning up isolated **Worker** workspaces never freezes HTTP or WebSocket traffic.
26. As an agent calling `read_board`, I want cursor updates written once atomically and broadcast once so that read calls avoid redundant disk I/O and duplicate snapshot frames.
27. As a maintainer enforcing repository contracts, I want DSH core isolation, existing single-swarm `?swarmId=` compatibility, zero new client console noise, clean zero-comment code, and updated bundle-size budgets verified automatically by tests.

## Implementation Decisions

### DSH Reuse and Isolation Boundaries

- **Host carrier reuse**: Continue registering read-only `GET`/`HEAD` routes exclusively through DSH's `connection.fetch` service so Host/Origin trust checks, peer authentication, HTTP/Desktop/Worker forwarding, and downstream response backpressure are reused without modifying upstream DSH code.
- **No core WebSocket hijacking or private sockets**: Do not attach SwarmBeat traffic to DSH's shared remote-stream WebSocket and do not register custom WebSocket upgrade routes.
- **Passive client connection bridge**: Integrate with DSH's client connection service strictly via type-only imports and dynamic Cordis service injection, guarding event-listener registration for minimal mock contexts that omit event subscription methods. Observe connection state, generation identity, and reset notifications passively; **never** invoke DSH's global reconnect method. Trigger immediate SwarmBeat retry/reset only when the active connection generation identifier actually advances past a previously seen value (filtering out initial cold-start establishment) or when a session is already in `reconnecting` or `error`.

### Unified Multiplexed SSE Wire Protocol and Backwards Compatibility

- **Single client protocol**: Clients always connect to `/api/agy-swarm/events?swarmIds=<comma-separated-ids>` regardless of whether 1 or N active swarms are tracked, ensuring identical framing and parsing across 1-to-N transitions. Debounce active-set membership changes by approximately 80 ms before replacing the active stream URL.
- **Host backwards compatibility**: Keep supporting single-swarm `?swarmId=<id>` on the Host with un-enveloped legacy event frames and scalar `Last-Event-ID: <seq>` resume so existing callers and tests remain intact.
- **Header-only resume cursors**: Send resume positions exclusively via the standard `Last-Event-ID` HTTP request header (no `?afterSeq=` query parameter). In multiplexed mode, format values as comma-separated `<swarmId>:<seq>` vector entries; ignore malformed or unknown entries safely and emit the authoritative current snapshot for any swarm lacking a valid cursor.
- **Bounded inline replay**: On reconnect with a valid cursor, replay missed **Board** messages inline when the gap does not exceed `200` messages and `1 MiB` per swarm; when a gap exceeds either bound, skip inline replay and emit the latest `snapshot` (and `stage` when present) so the client performs paginated HTTP catch-up.

### Host SSE Keepalive, Headers, Backpressure, and Teardown

- **Keepalive and anti-buffering headers**: Emit standard SSE comment heartbeats (`: keepalive\n\n`) every `20 s` from one shared `.unref()` timer across all live streams (with injectable interval for deterministic testing). Return `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no` alongside `text/event-stream; charset=utf-8` so proxies and optional compression middleware do not buffer frames.
- **Bounded-memory backpressure without force-closing**: Check stream `desiredSize` before enqueueing. When `desiredSize <= 0` (stalled consumer or slow external device):
  1. Drop keepalive comments immediately.
  2. Coalesce pending `snapshot` and `stage` frames to the latest single entry per swarm.
  3. Track per-swarm queued message lag; if lag exceeds `200` messages while stalled, emit a Host warning via the Cordis logger (`ctx.logger.warn`) and collapse that swarm's pending queue down to a single latest `snapshot` (so the client detects the sequence gap and catches up over HTTP once the socket drains). Do not force-close stalled streams.
- **Deterministic lifecycle teardown**: Maintain an active-stream registry so `Board` closure, root-session swarm disposal, and HTTP route disposal immediately terminate associated streams and release listeners. Coalesce multiple same-tick `onChange` notifications into one `snapshot` broadcast via microtask scheduling, and size event listener limits appropriately for concurrent subscribers.

### Client `fetch` + `ReadableStream` SSE Transport and State Recovery

- **Custom SSE transport**: Replace native `EventSource` in the client transport with a `fetch` + `ReadableStream` SSE reader using the existing `fetchImpl` transport seam. Parse SSE fields (`event`, `data`, `id`, comment lines) incrementally across arbitrary chunk boundaries, treat any received byte chunk (including `: keepalive` comments) as stream liveness, expose HTTP status codes and `Retry-After` values directly, and distinguish clean EOF from network aborts/errors.
- **Timeouts, watchdog, and backoff**:
  - Client byte-level stream watchdog: `60 s` (3× heartbeat interval); silence beyond this aborts and schedules reconnect.
  - Per-request HTTP `fetch` timeout: `15 s` enforced via explicit `setTimeout` + `AbortController` (compatible with Vitest fake timers).
  - Jittered exponential backoff: `500 ms` base doubling to a `15 s` cap with 50–100% jitter; honor valid `Retry-After` delays when provided.
  - Terminal classification: pause automatic retries on `401`/`403` and on initial `404` (when no ready board state exists), surfacing the error until a DSH `connection/reset` or explicit manual retry.
- **Browser network and visibility hooks**: Pause automatic retry attempts while browser `offline` or DSH `disconnected`. On `online` or document becoming `visible`, probe/reconnect immediately if more than one heartbeat interval (`20 s`) has passed since the last received stream bytes.
- **State-machine deadlock fixes**:
  - Any `stream_open` arriving while public state is `error` triggers a fresh full load regardless of whether stream status was `connecting` or `reconnecting`.
  - When `catch_up_error` fires while `catchUpQueued` is true (or gaps remain), preserve queued catch-up intent and schedule a retry instead of silently dropping it; preserve newer pending live snapshots and stage snapshots across transient catch-up failures.
  - When `page_error` fires, keep pagination state recoverable on subsequent retry or catch-up rather than permanently stranding `hasMoreHistory`.
- **Subpath reverse-proxy compatibility**: Resolve both Board API URLs and **Swarm Stage** content/asset URLs against `document.baseURI` when no explicit `basePath` override is supplied.

### Cross-Tab Sharing, Settled Swarm Policy, and Connection-Pool Smoothing

- **Cross-tab `BroadcastChannel` leader-follower coordination**: Coordinate tabs on the same origin through a single `BroadcastChannel` (with heartbeat/lease expiry and automatic transparent direct-stream fallback when `BroadcastChannel` is unavailable). The leader tab owns the sole **Multiplexed Board Stream**, merges the union of active swarm IDs across tabs, relays frames and stream health to followers, and tracks per-swarm cursors so a newly elected leader resumes cleanly via `Last-Event-ID` upon leader exit or crash.
- **Settled Swarm zero-SSE policy**: Treat any swarm whose snapshot satisfies `finished === true` and `counts.working === 0` as a **Settled Swarm**. Do not include **Settled Swarms** in the **Multiplexed Board Stream**; hydrate them with one-shot HTTP fetches only. When the sidebar observes the `agySwarm` **Session Projection** transition back to `finished: false` (**Reopen**), automatically add the swarm back to the active multiplexed stream and catch up.
- **Burst concurrency smoothing**:
  - Reduce **Swarm Stage** HTML sibling asset loading concurrency from `24` parallel fetches to a bounded pool of `3`.
  - Cap per-member token usage projection refresh RPC concurrency in Overview at `2`.
  - Stagger initial full-load requests so startup does not consume five simultaneous slots alongside the SSE stream.
  - Skip redundant 3-GET catch-up calls after reconnect when the opening `snapshot` and `Last-Event-ID` replay confirm no missing sequence gap and no prior stream degradation.
- **Configurable linger window**: Add optional `lingerMs` to **Board Sync Store** options (`3–5 s` in production to absorb quick tab switches; `0` default in tests for deterministic immediate teardown; LRU eviction still disposes lingering idle sessions immediately when capacity is exceeded).

### UX Grace Window and Observability

- **Transient reconnect banner grace**: Delay showing the transient `reconnecting` banner for `2 s` after entering `reconnecting`; clear the timer immediately if live status returns within `2 s`. Display `error`, `degraded`, and terminal `401`/`403`/`404` states immediately with manual retry action.
- **Log discipline**: Add zero new client `console.warn` / `console.log` calls to protect client bundle size and avoid console noise. Emit Host warnings via `ctx.logger.warn` only for backpressure backlog collapse and abnormal stream teardown.

### Host Non-Blocking I/O and Single-Persist Reads

- **Async workspace operations**: Convert workspace copy, git command execution, and directory removal operations from synchronous blocking calls to async non-blocking equivalents while preserving existing error semantics, cancellation/cleanup invariants, and test hooks (adapting callers cleanly).
- **Async baseline stage scanning**: Convert initial workspace baseline directory scanning for **Swarm Stage** watching from synchronous traversal to bounded async traversal with identical exclusion rules and entry caps.
- **Combined roster persistence on read**: Combine `markRead` and `markSeen` cursor advances into a single atomic persistence write and a single `onChange` notification during agent `read_board` calls, cutting four synchronous writes and two snapshot broadcasts down to one coordinated update path.

### Bundle Budget and Repository Guardrails

- **Client bundle and tarball budgets**: Raise the `lib/client.js` bundle budget by `+16 KB` raw (`482,000 B` -> `498,000 B` raw) and proportionally for gzip (`134,500 B` -> `140,500 B`), and align the packed tarball limit from `256,000 B` to `272,000 B`.
- **Structural discipline**: Decompose new logic into focused modules obeying the 400-line file cap, strict TypeScript (no `any`), unidirectional dependency-cruiser DAGs, zero-comment policy, and CSS Module line caps.

## Testing Decisions

Good tests assert externally observable behavior—streamed frames, HTTP status/header contracts, state transitions, delivered messages, DOM banners, concurrency peaks, and non-blocking event-loop responsiveness—using deterministic fake timers and injected transport/channel doubles rather than peeking into private fields or internal call counts.

Test across four high-value seams:

1. **Client Sync & Transport Seam**: Drive the **Board Sync Store** and `BoardTransport` with an injected `fetchImpl`, controllable `ReadableStream` bodies, fake `BroadcastChannel`, and Vitest fake timers. Verify incremental SSE parsing across split chunks, `: keepalive` comment watchdog reset and `60 s` expiry, `Last-Event-ID` vector header formatting, debounced 1-to-N multiplexing handoff, `15 s` HTTP fetch timeout, jittered backoff + `Retry-After`, terminal `401`/`403`/initial-`404` pause, `full_load_error` + `connecting -> stream_open` recovery, `catch_up_error` queue retry, `page_error` recoverability, zero-GET reconnect when caught up, `lingerMs` retention and LRU eviction, leader failover, and `document.baseURI` subpath resolution. Prior art: existing client board-sync store test suite.
2. **Host HTTP Route & Orchestrator Seam**: Exercise `registerSwarmHttpRoutes`, `Board`, `WorkspaceManager`, `stage-watcher`, and `AgySwarmService` end-to-end with in-memory/temp directories and fake timers. Verify `?swarmId=` legacy compatibility, `?swarmIds=` multiplexing, `Last-Event-ID` bounded replay (`<= 200` messages and `<= 1 MiB`) vs snapshot fallback, `20 s` `: keepalive` heartbeats, anti-buffering headers, `desiredSize <= 0` heartbeat drop + snapshot/stage coalescing + `> 200` lag collapse with `ctx.logger.warn`, stream closure on `Board.close()`/root disposal/route disposal, same-tick `onChange` microtask coalescing, single-write/single-broadcast agent `read_board`, and async workspace copy/git/delete plus baseline scan without blocking timers. Prior art: existing host route, board, and workspace test suites.
3. **Client DSH Integration & UI Slot Seam**: Exercise `SwarmBoardTab`, sidebar/dock/PiP slots, HTML sibling asset loader, token-usage hook, and the passive DSH connection bridge. Verify the `2 s` `reconnecting` banner grace vs immediate `error`/`degraded`/terminal rendering, **Settled Swarm** zero-SSE loading and automatic live upgrade upon `agySwarm` **Session Projection** **Reopen**, HTML sibling asset concurrency `<= 3`, member projection refresh concurrency `<= 2`, `typeof ctx.on === 'function'` guard on minimal mock contexts, ignoring cold-start `connection/reset`, never invoking `ctx.connection.reconnect()`, and zero `axe-core` violations. Prior art: existing client slot, bundle mock-context, and accessibility test suites.
4. **End-to-End Desktop & Web Harness Seam**: Update the Electron Desktop integration harness to capture streamed `/api/agy-swarm/events` frames over `fetch` instead of relying exclusively on `Network.eventSourceMessageReceived`. Assert single-stream multiplexed delivery, read-only `GET` route contract, silent-period survival past heartbeat intervals, and passing bundle/tarball size budgets. Prior art: existing Desktop/Web integration, bundle, and release contract tests.

## Out of Scope

- Modifying any upstream `deepseek-harness` package (including Electron `forwardWebRequest` `bodyTimeout` configuration or `dsh-api-gateway` WebSocket heartbeat settings).
- Replacing DSH's core `/api/remote-stream` WebSocket or adding SwarmBeat traffic to DSH's shared WebSocket.
- Adding persistent disk or `localStorage` client reconnect logs (per [ADR-0003](../adr/0003-hybrid-tier2-disk-and-dsh-projection-sync.md) and [ADR-0008](../adr/0008-client-board-sync-store-and-protocol-wire-schemas.md)).
- Expanding the `agySwarm` **Session Projection** schema to embed **Swarm Stage** summaries or **Board** messages.
- Supporting `?afterSeq=` query-parameter resume cursors.
- Fixing unrelated global DSH connection loss caused by external Wi-Fi roaming, host sleep, or other plugins.

## Further Notes

- Ticket breakdown via `/to-tickets` should sequence Host wire compatibility and non-blocking I/O foundations alongside Client transport/state-machine fixes before wiring `BroadcastChannel` multiplexing, UX grace polish, and the Desktop E2E stream-capture upgrade.
- If upstream `deepseek-harness` later configures `bodyTimeout: 0` on streaming forwards in Desktop, SwarmBeat's `20 s` comment heartbeat remains beneficial for reverse proxies, NAT traversal, and half-open TCP detection with zero downside.
