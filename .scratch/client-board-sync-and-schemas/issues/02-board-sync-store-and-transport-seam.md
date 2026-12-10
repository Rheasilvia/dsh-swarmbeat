# 02: 构建消息板同步存储（Board Sync Store）深模块与只读传输接缝

**What to build:** 交付不对外发布的客户端同步入口与实例级纯内存 **消息板同步存储（Board Sync Store）** 深模块（提供 `createBoardSyncStore`、`useBoardSync`、`createFetchBoardTransport`、`createStaticBoardSyncState` 与 5 方法存储接口），以及双方法原始线缆 `BoardTransport` **接缝（Seam）**（生产 HTTP/SSE **适配器（Adapter）** 与测试目录私有内存 **适配器**），在内部收口首包即渲染、后台分页按 `seq` 归并、控制记录 `syncedHead` 防空转、请求代数护卫、`pendingViewHead` 单槽尾合批、`graph` 空板兜底、分级容错、断线自动 `since` 追平、手动重试重建流及默认 8 槽纯内存 LRU（连带淘汰 `tabRequest`）。

**Blocked by:** 01: 统一 Protocol 运行时 Zod 校验契约并迁移 Host 与内部导入

**Status:** done

- [x] 公开插件入口继续严格仅导出 `inject` 与 `apply`，新增的客户端同步入口不列入 `package.json` `exports`；私有内存传输 **适配器** 仅存在于客户端测试目录内。
- [x] `getSnapshot` 严格保持无副作用且满足 React 19 `useSyncExternalStore` 的 `Object.is` 引用稳定性；切换未缓存 `swarmId` 立即呈现 `loading`（无跨协作组闪屏），重开已缓存协作组秒现并在后台按 `contiguousSeq` 增量追平。
- [x] 首包与快照就绪即切至 `ready`，后台分页与并发 SSE 消息通过 `Map<number, DecoratedBoardMessage>` 按 `seq` 升序无覆盖归并；`syncedHead` 防止仅由控制记录推高 `head` 引发无限追平；请求代数护卫丢弃过期响应。
- [x] 已有消息时不随 `onSnapshot` 重拉 `graph`（仅空板兜底）；`view` 按 `snapshot.head` 去重与单槽尾合批，跳过与首屏重合的初始 SSE `snapshot` 帧。
- [x] 分级容错生效：首屏/显式拉取或 Schema 校验失败进可重试 `error` 态；`view` `{ ok: false }` 隔离到概览错误态；后台刷新失败留存现有数据并报非阻断 `refreshError`；SSE 畸形帧安全忽略并标 `degraded`；断线标 `reconnecting` 并在重连或 `head` 推进时自动 `since` 追平；手动 `retry` 撕毁并重建 SSE 流。
- [x] 实例级纯内存 LRU（默认 `8`，`< 1` 抛 `RangeError`）仅淘汰无订阅者条目并连带清理 `tabRequest`，全程不写入 `localStorage` 等浏览器持久化存储；内存适配器测试与 `createFetchBoardTransport` 契约测试全部通过。
