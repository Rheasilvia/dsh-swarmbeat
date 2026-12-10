# 04: 接入 SwarmBoardTab 判别同步态、统一 DSH 六入口挂载与 Playground 预览

**What to build:** 将消息板界面升级为消费判别联合 `syncState`（显式渲染加载态、首屏可重试错误态、非阻断断线重连/流降级/刷新异常提示横幅与中英双语词条），以实例级 **消息板同步存储（Board Sync Store）** 替换原有侧栏同步逻辑与模块级全局映射、统一 6 个“打开消息板”入口的 `tabRequest` 派发、删除旧传输模块、更新 Playground 静态多状态预览，并补齐完整挂载与交互测试及全量构建校验。

**Blocked by:** 02: 构建消息板同步存储（Board Sync Store）深模块与只读传输接缝, 03: 以 Protocol Zod 校验消除客户端会话投影与协作运行事件的无校验断言

**Status:** done

- [x] `SwarmBoardTab` 消费判别联合 `syncState` 与 `onRetry`，完整渲染 `idle`、`loading`、`error`（含重试按钮）以及 `ready` 下的非阻断 `reconnecting` / `degraded` / `refreshError` 提示与 **派生概览（Derived Overview）** 兜底，中英双语词条齐备。
- [x] 客户端插件挂载生命周期内创建并释放单一 `BoardSyncStore` 实例，移除全局标签状态映射与旧传输模块，6 个“打开消息板”入口统一走单一路由助手（默认 `'board'`，Run Panel 图谱入口传 `'graph'`）。
- [x] Playground 通过 `createStaticBoardSyncState` 复用同一判别态并在界面提供同步状态切换与点击重试复位演练。
- [x] RTL 与 Cordis 挂载测试覆盖 `sidebarRight` 完整挂载、6 个打开入口联动、畸形投影降级、插件作用域销毁以及 `SwarmBoardTab` 全状态交互；全量 `pnpm run check` 七项检查与 Prettier 格式检查全部通过。
