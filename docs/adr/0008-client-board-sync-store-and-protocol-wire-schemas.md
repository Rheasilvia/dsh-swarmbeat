# 0008. 客户端消息板同步存储、共享 Protocol 校验契约与内部测试接缝

- Status: accepted
- Date: 2026-12-10
- Deciders: `dsh-agy-swarm` maintainers

## Context

客户端侧栏数据同步此前内联在 `mount.ts` 的 `SwarmSidebarBoardContainer` 与 `transport.ts` 中，存在四类结构性缺陷：

1. `SwarmProjectionSnapshotSchema` 滞留在 `host/lib/projection.ts`，受 `client-no-node-packages` 约束无法被 `client` 复用，导致 HTTP、SSE、`agySwarm` 会话投影与 `plugin:agy-swarm/state` 事件读取共有 13 处无校验 `as` 断言。
2. 侧栏挂载时顺序分页瀑布流会阻塞首屏并在完成时以 `setMessages(collected)` 覆盖并发到达的 SSE 消息；SSE 首帧 `snapshot` 触发重复的 `graph`/`view` 拉取；HTTP 错误静默吞没且缺少断线重连追平。
3. `pendingBoardTabBySwarm` 为无界模块全局单例，跨插件实例/测试泄漏，且 6 个“打开消息板”入口中仅 `SwarmRunPanel` 发送标签切换请求。
4. 受 `.dependency-cruiser.cjs` `tests-through-entrypoints` 与 `client/index.ts`（仅导出 `inject` / `apply`）约束，侧栏同步逻辑与 `transport.ts` 长期处于 0% 覆盖状态。

## Decisions

1. **统一从 `protocol/index.ts` 导出全部运行时 Zod 校验 Schema，删除薄壳 `protocol/view-schema.ts`**：
   - 将 `agySwarm` 会话投影、装饰消息、图谱快照、`Overview` 与只读连接桥 `/api/agy-swarm/*` 的响应/SSE 帧 Zod Schema 统一收口于 `src/packages/protocol/index.ts`，迁移既有 4 处 `view-schema.ts` 内部导入并删除该转发入口；`host/lib/projection.ts` 直接复用 `protocol` Schema。
   - **权衡**：`protocol/index.ts` 引入 `zod` 依赖（`zod` 已为根包依赖且在 `tsdown.config.ts` 中外置为平台模块，零额外客户端打包成本），换取 `host` 与 `client` 单一权威运行时契约并消灭全部 I/O 接缝 `as` 断言。

2. **引入实例级纯内存消息板同步存储（Board Sync Store）与双方法原始线缆传输接缝**：
   - 同步存储按插件实例创建（无模块全局单例），内置默认容量为 `8`（可配置）的有界纯内存 LRU 缓存，淘汰非活跃 `swarmId` 时同步清理其缓存数据与 `tabRequest`；严守 ADR-0003，绝不将消息板或成员表事实写入 `localStorage`。
   - 面向调用方提供 5 方法接口（`getSnapshot`、`subscribe`、`requestTab`、`retry`、`dispose`）与 React 19 `useBoardSync` 订阅钩子（由 `subscribe` 执行引用计数激活，`getSnapshot` 严格纯函数并保持 `Object.is` 引用稳定），统一收口 `mount.ts` 全部 6 个打开入口。
   - 面向传输层提供 2 方法原始线缆 `BoardTransport` 接缝（`fetch(request, signal)` 返回封闭判别结果、`subscribeEvents(swarmId, observer)` 传递原始事件名与字符串帧），将 Zod 校验与 SSE 解析全部保留在同步存储内部，确保生产适配器与内存测试适配器执行完全一致的容错与校验路径。
   - 内部采用首包即渲染 + 后台分页按 `seq` 归并、分离 `contiguousSeq` 与 `syncedHead` 防控制记录空转、请求代数护卫、`pendingViewHead` 单槽尾合批、`messages.length > 0` 跳过 `graph` 重拉、独立 `BoardStreamHealth` 状态与分级容错（断线重连自动 `since` 追平、畸形 SSE 帧非阻断降级、手动重试重建流）。

3. **新增不对外发布的包根窄入口 `src/packages/client/sync.ts` 作为内部测试与复用接缝**：
   - 严格保持 `src/packages/client/index.ts` 与 `src/client.ts` 仅导出 `inject` / `apply`，`src/packages/client/sync.ts` 不列入 `package.json` `exports`。
   - 内存传输适配器保留在 `src/packages/client/tests/` 内（受 `tests-folder-is-private` 隔离，不混入生产 `lib/`）；`SwarmBoardTab` 消费统一判别态 `syncState` 并通过 `createStaticBoardSyncState` 在 Playground 复现 `loading`/`error`/`reconnecting`/`degraded` 全部状态。

## Consequences

- `host` 与 `client` 在 `protocol` 接缝处共享唯一运行时校验定义，任何线缆字段漂移都会在编译期与测试期立即暴露。
- 侧栏实时同步、并发竞态、断线追平与 LRU 淘汰可在无全局 `fetch`/`EventSource` 打桩的前提下确定性验证；后续客户端 UI 偏好持久化将保持在独立接缝中，不污染纯内存同步存储。
