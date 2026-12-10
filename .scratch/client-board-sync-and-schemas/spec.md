# Specification: Wave 1 — 消息板同步存储（Board Sync Store）与共享 Protocol 运行时校验契约

**Status:** ready-for-agent

## Problem Statement

在 DeepSeek Harness（DSH）右侧栏查看活跃或历史协作组的 **消息板（Board）** 时，现有客户端同步与协议解码存在四类结构性缺陷：

1. 运行时 Zod 校验 Schema 滞留在 Host 内部，Browser Client 无法复用，导致 HTTP 响应、SSE 帧、**会话投影（`agySwarm`）** 与持久化状态事件读取遍布无校验 `as` 类型断言，线缆字段漂移或残缺载荷可能直接导致运行时异常。
2. 侧栏挂载时必须等待所有历史分页串行拉完才渲染首屏，且加载完成时整包覆写消息列表，静默丢失期间并发到达的 SSE 实时消息；SSE 建立瞬间的首帧快照还会触发重复的图谱与概览 HTTP 请求；加载失败被静默吞没，断线后也不会追平遗漏消息。
3. 标签切换请求滞留在无界模块级全局映射中，跨实例与跨测试泄漏；在 6 个“打开消息板”入口中仅 **协作运行面板（Swarm Run Panel）** 会下发标签切换指令，其余入口容易停留在旧标签页；切换不同协作组时还会闪现上一组旧数据。
4. 受包入口隔离约束，侧栏同步逻辑与传输层长期处于零测试覆盖状态，缺少可替换的传输 **接缝（Seam）** 与内存 **适配器（Adapter）** 来确定性验证并发竞态与断线恢复。

## Solution

以第一波（#1 + #2）深化重构收口协议校验与客户端实时同步：

- **单一权威 Protocol 校验接缝**：将 **会话投影（`agySwarm`）**、装饰消息、图谱快照、概览视图以及 **只读连接桥（`connection.fetch`）** 全部响应与 SSE 帧的运行时 Zod 校验 Schema 统一导出于 `protocol` 根入口，删除薄壳 `view-schema` 转发入口，Host 与 Client 共用唯一运行时契约并消灭全部 I/O `as` 断言。
- **实例级纯内存消息板同步存储（Board Sync Store）**：引入与插件实例绑定、默认 8 槽有界纯内存 LRU（严守 ADR-0003 绝不写 `localStorage`）的深模块，隐藏首包即渲染 + 后台分页 `seq` 归并、`contiguousSeq`/`syncedHead` 控制记录防空转、请求代数护卫、`pendingViewHead` 单槽尾合批、`messages.length > 0` 跳过图谱重拉、分级容错与断线自动 `since` 追平，并通过双方法原始线缆传输 **接缝** 隔离生产 HTTP/SSE **适配器** 与测试内存 **适配器**。
- **统一判别态视图与六入口挂载**：将消息板视图切换为消费判别联合同步状态（显式呈现加载态、首屏可重试错误态、非阻断断线重连/流降级/刷新异常提示与重试动作），统一 6 个打开入口的 `tabRequest` 派发，并新增不对外发布的客户端内部同步入口供测试与复用。

## User Stories

1. As a human operator opening an uncached Swarm in the DSH right sidebar, I want the **消息板（Board）** to show a clear loading state immediately without flashing data from a previously viewed Swarm, so that I never confuse two collaborations.
2. As a human operator opening a large Swarm with multiple message pages, I want the first page of messages and snapshot to render immediately while remaining pages stream in the background, so that initial paint is not blocked by sequential pagination.
3. As a human operator watching an active Swarm during initial pagination, I want concurrent SSE messages arriving mid-pagination to merge cleanly by `seq` without being overwritten when pagination completes, so that live updates are never silently dropped.
4. As a human operator reopening a recently viewed Swarm in the same session, I want cached **消息板（Board）** data to display immediately while the client catches up via `since` in the background, so that switching back feels instant while staying fresh.
5. As a human operator opening a Swarm whose initial HTTP fetch fails or returns schema-invalid JSON, I want to see a clear error state with a Retry button instead of a silent empty board, so that I know sync failed and can recover in one click.
6. As a human operator watching a live Swarm when the SSE stream disconnects, I want a non-blocking reconnecting indicator that preserves my current board view and automatically catches up missed messages via `since` once reconnected (or when a snapshot head advances past synced messages), so that transient drops leave zero message gaps.
7. As a human operator watching a live Swarm when a malformed or schema-invalid SSE frame arrives, I want that frame to be safely ignored with a non-blocking stream degradation notice and retry action rather than crashing the sidebar, so that a single bad frame never breaks inspection.
8. As a human operator clicking Retry on a degraded, disconnected, or errored board, I want the client to tear down and rebuild the SSE stream and re-sync cleanly, so that recovery is deterministic.
9. As a human operator inspecting a Swarm whose **概览维护者（Narrator）** view file is broken (`ok: false`) or absent (`view: null`), I want the error or **派生概览（Derived Overview）** fallback to stay isolated to the Overview tab while Board, Members, and Graph remain fully usable.
10. As a human operator clicking any of the 6 "Open Board" entry points (Session Panel section, **实时状态栏（Swarm Status Bar）**, **协作运行面板（Swarm Run Panel）** Board button, **命令药丸（Command Pill）**, legacy wake bubble, or **唤醒通知（Board Wake Notice）** row), I want the sidebar to switch to the `Board` tab (and the **协作运行面板（Swarm Run Panel）** Graph button to switch to `Graph`), so that I am never stranded on an unrelated previously opened tab.
11. As a human operator browsing many Swarms over a long DSH session, I want the in-memory **消息板同步存储（Board Sync Store）** to evict inactive entries beyond its bounded LRU capacity (default 8) along with their pending `tabRequest`s while never evicting an actively subscribed Swarm and never writing Board facts to browser storage (ADR-0003).
12. As a human operator viewing a Swarm with frequent control records or live status changes, I want redundant `/api/agy-swarm/graph` fetches skipped whenever messages exist and `/api/agy-swarm/view` fetches deduplicated by `snapshot.head` (coalescing bursts into at most one trailing fetch and skipping the duplicate initial SSE snapshot frame), so that network traffic stays minimal and out-of-order HTTP responses never clobber newer state.
13. As a DSH host user viewing root Session chat cards or status dock when a malformed or partial **会话投影（`agySwarm`）** or `plugin:agy-swarm/state` record appears, I want runtime Zod validation to discard invalid payloads safely while preserving referential stability for valid projections, so that the host conversation never crashes or enters a render loop.
14. As a developer previewing states in the standalone Playground, I want the Board view to render static ready, loading, error, reconnecting, and degraded sync states through the exact same discriminated state shape used in DSH, so that UI states stay visually verifiable without a live host.
15. As a maintainer writing client tests, I want to inject a deterministic in-memory transport **适配器（Adapter）** through the unpublished client sync seam without monkey-patching global `fetch` or `EventSource`, so that pagination races, generation guards, schema errors, reconnect catch-ups, and LRU eviction are fast and non-flaky.

## Implementation Decisions

- **Unified Protocol Runtime Validation Seam (ADR-0008 Decision 1)**:
  - Consolidate and export all runtime Zod schemas (`SwarmProjectionSnapshotSchema`, `NullableSwarmProjectionSnapshotSchema`, `DecoratedBoardMessageSchema`, `SwarmGraphSnapshotSchema`, `BoardMessagesResponseSchema`, `BoardOverviewResponseSchema`, `SwarmSseFrameSchema`, `SwarmStateEventRecordSchema`, `SwarmOverviewViewSchema`, `parseSwarmOverviewView`) and wire types directly from the `protocol` package root entry point.
  - Normalize optional fields via `.transform(...)` so parsed objects conform strictly to `exactOptionalPropertyTypes: true` without casts.
  - Migrate existing internal `view-schema` imports to the `protocol` root entry point and delete the thin `view-schema` forwarding entry point.
  - Reuse the `protocol` projection schema in the Host projection registration module, removing duplicate local schema definitions.
  - Validate Client **会话投影（`agySwarm`）** reads through a `WeakMap`-memoized Zod parser (preserving `Object.is` stability for React 19 `useSessions` selectors), validate `plugin:agy-swarm/state` event-log records with `SwarmStateEventRecordSchema`, and replace unchecked `SidebarTabView` double casts with a runtime type guard.

- **Board Sync Store Hybrid Interface (ADR-0008 Decision 2 — Design It Twice Winner)**:
  - Expose 4 narrow functions from the unpublished client sync root entry point (not listed in published `package.json` `exports`; published client entry point remains strictly `inject` and `apply`): `createBoardSyncStore`, `useBoardSync`, `createFetchBoardTransport`, and `createStaticBoardSyncState`.
  - Keep the in-memory test transport **适配器（Adapter）** private inside the client test directory so test harnesses never ship in production source directories.
  - Decision-rich hybrid contract shapes (from Design It Twice):

```ts
export type BoardRequest =
  | { readonly endpoint: 'snapshot'; readonly swarmId: string }
  | {
      readonly endpoint: 'messages'
      readonly swarmId: string
      readonly since: number
      readonly limit: number
    }
  | { readonly endpoint: 'graph'; readonly swarmId: string }
  | { readonly endpoint: 'view'; readonly swarmId: string }

export type BoardHttpResult =
  | { readonly ok: true; readonly payload: unknown }
  | { readonly ok: false; readonly kind: 'http'; readonly status: number; readonly message: string }
  | { readonly ok: false; readonly kind: 'network'; readonly message: string }
  | { readonly ok: false; readonly kind: 'aborted' }

export interface BoardStreamObserver {
  readonly onOpen: () => void
  readonly onFrame: (event: string, rawData: string) => void
  readonly onError: () => void
}

export interface BoardTransport {
  fetch(request: BoardRequest, signal: AbortSignal): Promise<BoardHttpResult>
  subscribeEvents(swarmId: string, observer: BoardStreamObserver): () => void
}

export type BoardStreamStatus = 'idle' | 'connecting' | 'live' | 'reconnecting'
export type BoardRefreshStatus = 'idle' | 'refreshing' | 'paginating'

export interface BoardStreamHealth {
  readonly status: BoardStreamStatus
  readonly degraded: boolean
  readonly malformedFrameCount: number
  readonly lastMalformedReason?: string
}

export type BoardSyncError =
  | { readonly kind: 'http'; readonly endpoint: BoardRequest['endpoint']; readonly status: number; readonly message: string }
  | { readonly kind: 'network'; readonly endpoint: BoardRequest['endpoint']; readonly message: string }
  | { readonly kind: 'schema'; readonly endpoint: BoardRequest['endpoint']; readonly message: string }

export type BoardOverviewState =
  | { readonly status: 'empty' }
  | { readonly status: 'ready'; readonly view: SwarmOverviewView }
  | { readonly status: 'error'; readonly error: string }

export interface BoardReadyData {
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview: BoardOverviewState
  readonly lastSeq: number
  readonly hasMoreHistory: boolean
}

export type BoardSyncState =
  | { readonly status: 'idle'; readonly swarmId: null }
  | {
      readonly status: 'loading'
      readonly swarmId: string
      readonly stream: BoardStreamHealth
      readonly tabRequest?: BoardTabRequest
    }
  | {
      readonly status: 'ready'
      readonly swarmId: string
      readonly data: BoardReadyData
      readonly stream: BoardStreamHealth
      readonly refresh: BoardRefreshStatus
      readonly refreshError?: BoardSyncError
      readonly tabRequest?: BoardTabRequest
    }
  | {
      readonly status: 'error'
      readonly swarmId: string
      readonly error: BoardSyncError
      readonly stream: BoardStreamHealth
      readonly tabRequest?: BoardTabRequest
    }

export interface BoardSyncStore {
  getSnapshot(swarmId: string | null): BoardSyncState
  subscribe(swarmId: string | null, listener: () => void): () => void
  requestTab(swarmId: string, tab?: SwarmBoardViewTab): void
  retry(swarmId: string | null): void
  dispose(): void
}
```

- **Core Concurrency, Ordering & Caching Invariants**:
  - **Pure `getSnapshot`, commit-phase `subscribe`**: `getSnapshot(swarmId)` has zero I/O or LRU side effects and preserves `Object.is` referential stability for React 19 `useSyncExternalStore` (including uncached `loading` shells and `idle` for `null`). Active sync leases and SSE streams start/stop via ref-counted `subscribe` / unsubscribe.
  - **In-process Zod validation**: `BoardTransport` returns raw `unknown` HTTP payloads and raw SSE `(event, rawData: string)` strings; the store executes all Zod parsing and `JSON.parse` internally so production and test adapters share one exact validation path.
  - **Gap-safe `seq` merge & control-record guard**: Messages merge via `Map<number, DecoratedBoardMessage>` materialized in ascending `seq` order. Track `contiguousSeq` (advancing only on contiguous page loads or live non-paginating SSE messages, never leaping past unpaged history on mid-pagination SSE frames) separately from `syncedHead` (highest `head` verified by a completed messages read, preventing control-record-only `head` increments from triggering infinite catch-up loops). Within a generation, an HTTP snapshot with `head < currentSnapshot.head` never regresses a newer SSE snapshot.
  - **Generation guard & request deduplication**: Every lifecycle transition (`0 -> 1` subscribe, `1 -> 0` unsubscribe, `retry`, `dispose`, eviction) increments a per-entry generation counter and aborts its `AbortController`; late responses with mismatched generations are discarded. Fetch `/api/agy-swarm/graph` only when `messages.length === 0`. Deduplicate `/api/agy-swarm/view` via `fetchedViewHead`, `inFlightViewHead`, and a single-slot `pendingViewHead` trailing coalescer, skipping the duplicate initial SSE snapshot frame.
  - **Bounded pure-memory LRU**: Default capacity `8` (configurable `>= 1`). Evicts least-recently-used inactive (`subscribers === 0`) entries along with cached state and `tabRequest`. Never evicts actively subscribed entries; defers eviction until release.
  - **Unified DSH mount & Board UI**: Instantiate one `BoardSyncStore` per plugin registration lifecycle and dispose it on Cordis scope cleanup. Route all 6 open-board entry points through one helper (`tab = 'board'` default, `'graph'` for the Run Panel Graph button). Update `SwarmBoardTab` to consume `syncState` + `onRetry` and add bilingual EN/ZH locale strings for loading, error, retry, reconnecting, and stream-degraded notices; update Playground to drive `SwarmBoardTab` via `createStaticBoardSyncState` with a selector to preview sync states.

## Testing Decisions

Tests assert observable behavior exclusively through the 3 confirmed highest-level public seams (no testing private internals, replace shallow pass-through tests rather than layering):

1. **Protocol validation seam (`protocol` root entry point)**:
   - Verifies round-trip acceptance and malformed rejection across all exported Zod schemas (`SwarmProjectionSnapshotSchema`, `DecoratedBoardMessageSchema`, `SwarmGraphSnapshotSchema`, `BoardMessagesResponseSchema`, `BoardOverviewResponseSchema`, `SwarmSseFrameSchema`, `SwarmStateEventRecordSchema`, `SwarmOverviewViewSchema`), including optional-property normalization under `exactOptionalPropertyTypes` and existing Host projection/route integration tests.
   - Prior art: existing protocol and host tests under `protocol/tests/` and `host/tests/`.
2. **Board Sync Store & `BoardTransport` seam (`client/sync` root entry point)**:
   - Uses a private in-memory `BoardTransport` adapter inside `client/tests/` to deterministically verify: uncached loading without cross-swarm flash, first-page immediate paint + background pagination + concurrent SSE merge without overwrite, `contiguousSeq`/`syncedHead` gap safety with control records, out-of-order HTTP generation rejection, `graph` suppression when non-empty and `view` `head` dedup + trailing coalesce, initial HTTP/Zod blocking error + retry, overview-local `ok: false` isolation, malformed SSE frame non-blocking degradation, SSE disconnect `reconnecting` + reconnect/`head`-advance automatic `since` catch-up, manual retry stream teardown/rebuild, and bounded LRU eviction co-evicting `tabRequest` while pinning active swarms.
   - Adds a focused contract test on `createFetchBoardTransport` (injecting fake `fetchFn` and `createEventSource`) verifying URL query encoding, `no-store`, HTTP/network/abort result mapping, and `EventSource` listener registration/cleanup without global monkey-patching.
3. **Client mount & `SwarmBoardTab` view seam (`client/index` and `client/preview` entry points)**:
   - Verifies full Cordis registration including `sidebarRight` slot mounting and scope disposal cleanup, all 6 open-board entry points dispatching unified `tabRequest` (`'board'` vs `'graph'`), `WeakMap`-memoized Zod projection reading (valid reference stability + invalid payload resilience), `swarm-run-definition` malformed event resilience, and RTL + `userEvent` rendering of `SwarmBoardTab` across `loading`, `error` + Retry click, `ready` + `reconnecting`/`degraded`/`refreshError` notices, and **派生概览（Derived Overview）** fallback.
   - Prior art: existing RTL + Cordis mount tests in `client/tests/client.test.tsx` and `client/tests/swarm-run.test.tsx`.

## Out of Scope

- Wave 2 client UI-preferences persistence (`localStorage` / #3).
- Wave 2 decomposition of `SwarmBoardTab` / `SwarmGraphPanel`, shared Markdown/Wake/icon consolidation, internal `client/lib/` directory sub-layering, or retiring `preview.tsx` exports (#4, #5, #6).
- Any changes to backend `/api/agy-swarm/*` HTTP/SSE route behavior or Tier 2 disk formats (ADR-0003).
- Writing Board messages, snapshots, or Roster state to `localStorage`, `sessionStorage`, or IndexedDB.
- Publishing `client/sync` in `package.json` `exports`.

## Further Notes

- Authoritative architectural record: `docs/adr/0008-client-board-sync-store-and-protocol-wire-schemas.md` and `GLOSSARY.md`.
- All code changes must strictly pass `pnpm run check` (including zero-comment enforcement via `verify:no-comments`, `.dependency-cruiser.cjs` boundaries, `oxlint --type-aware`, `tsc --noEmit`, `build`, `build:playground`, and `vitest run`).
