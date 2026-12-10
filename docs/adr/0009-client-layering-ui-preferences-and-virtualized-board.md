# 0009. 客户端目录分层、版本化偏好存储、虚拟化看板与共享原语收口

- Status: accepted
- Date: 2026-12-10
- Deciders: `dsh-agy-swarm` maintainers

## Context

在 [ADR-0008](file:///Users/mengjiechen/Documents/rea-agy/dsh-agy-swarm/docs/adr/0008-client-board-sync-store-and-protocol-wire-schemas.md) 收口协议校验与侧栏同步存储后，客户端包 `src/packages/client/` 与独立演练场 `playground/` 仍存在四类架构与体验债务：

1. **目录扁平与门面耦合**：`client/lib/` 下全部文件平铺在同一层级，`.dependency-cruiser.cjs` 缺少客户端内部单向依赖规则；演练场夹具 `fixtures.ts` 与 `playground.*` 词典混入生产构建图谱；`preview.tsx` 兼具演练场入口与近 30 个测试导出；`mount.ts` 对多个 slot 重复书写 `useSessions` 投影选择与透传包装。
2. **UI 偏好零持久化**：Graph 控件（`hideInactive`、`expandAll`、`pacing`、`speed`）、Board 自动跟随、`SwarmRunPanel` 手动折叠覆盖与演练场主题/语言/场景在切换标签或刷新页面后全部丢失。
3. **重型巨石视图与三处已验证缺陷**：`SwarmBoardTab`（822 行）与 `SwarmGraphPanel`（693 行）各自混合纯派生、布局数学、虚拟滚动与多面板 UI；长消息板无 DOM 窗口虚拟化；悬停节点触发整面板重绘；存在 `Follow` 恢复不清除 `#seq` 高亮、`Filter @member` 大小写敏感、以及 `derived-overview` / `graph-timeline` 误匹配行内反引号 `[done]` / `@all` 的缺陷。
4. **原语重复、状态漂移与缺失防护**：Swarm/Chevron SVG 与 Markdown 样式在 3~5 处重复复制；唤醒信封解析视图在 `SwarmTurnTriggerView` 与 `SwarmLegacyWakeBubble` 间分叉；成员展示态在 6 处各行其是（`SwarmStatusBar` `data-state` 未同步 `finished`/`paused`、Overview 直接输出未翻译枚举）；DSH 宿主插槽缺少 `ErrorBoundary` 隔离，CSS 缺少 `prefers-reduced-motion` 与 Graph SVG 边键盘可达性，且残留已废弃的 `SwarmTurnTailCard` 与 11 个死词条。

## Decisions

1. **包内六层单向依赖架构与内部窄入口拆分**：
   - 将 `src/packages/client/lib/` 划分为六个职责清晰的内部目录，并由 `.dependency-cruiser.cjs` 强制执行单向依赖与零 `lib/` 顶层残留：`domain/`（纯领域派生与词典，禁止依赖 React） → `state/`（内存同步与版本化偏好存储） → `primitives/`（`SwarmIcons`、`BoardMarkdown`、`BoardWakeNotice`、`SlotErrorBoundary`） → `views/`（`board/`、`graph/` 及会话卡片视图） → `dsh/`（`mount.ts`、`slot-wrappers.ts`、`user-text-rules.ts`、`swarm-run-definition.ts`）；`playground/` 独立存在，`dsh/` 与 `client/index.ts` 严禁依赖 `playground/`。
   - 保持 `src/packages/client/index.ts` 与 `src/client.ts` 仅导出 `{ inject, apply }`；将 `preview.tsx` 收口为仅导出 `SwarmPlaygroundWorkbench` 与演练场偏好存储，将内部单测导入迁至不对外发布的 `src/packages/client/testing.ts` 与 `src/packages/client/prefs.ts`；将 `fixtures.ts` 与 `playground.*` 词典移入 `lib/playground/`，在 `tests/bundle.test.ts` 中断言生产产物 `lib/client.js` 零演练场残留。

2. **共享版本化存储引擎与双键隔离的客户端偏好存储（UI Preferences Store）**：
   - 新增可注入 `StorageAdapter` 的通用版本化存储引擎 `createVersionedStorageStore`（`version` 信封、Zod 校验、异常与损坏载荷静默回退默认值、`QuotaExceededError` 安全容错、`Object.is` 引用稳定缓存以及跨标签页 `storage` 事件同步）。
   - 严守 ADR-0003 仅存 UI 偏好、绝不写入消息板或成员表领域事实，并拆分为两把独立 `localStorage` 键以保证生产包零演练场 Schema：
     - 生产键 `dsh-agy-swarm:ui-prefs:v1`：`graph` 控制项、`board.follow` 与有界 LRU（上限 `16`）按 `swarmId` 记录的 `activeTab` 及 `SwarmRunPanel` `{ phaseKey, open }` 折叠覆盖；Board 搜索词、频道/快捷筛选与展开行保持纯内存，避免重开看板时静默隐藏消息。
     - 演练场键 `dsh-agy-swarm:playground-prefs:v1`：`theme`（`null` 回退系统 `prefers-color-scheme`）、`locale`、`scenario`、`overviewMode`、`syncMode`、`boardTab`，并同步更新 `html[lang]`。

3. **基于 `@tanstack/react-virtual` 的虚拟化看板、图谱画布隔离与三项缺陷修复**：
   - 将 `@tanstack/react-virtual` 安装至 `devDependencies`（生产包 `tsdown.config.ts` 已将其列入 `PLATFORM_MODULES` 外置）驱动 `SwarmBoardFeed` 消息流虚拟窗口，配合 `useDeferredValue(searchQuery)`、`React.memo` 行组件及保持零 `scrollIntoView()` 的局部 `scrollToIndex` 对齐，并通过零高度 `observeElementRect` 回退适配 `jsdom` 测试。
   - 拆出纯函数 `board-filter.ts` 与 `graph-layout.ts`，在 `SwarmGraphPanel` 使用单一 `graphReplayReducer` 管理回放与选中状态，并将 `hoveredNodeId` 隔离至 `SwarmGraphCanvas` 内部以消除悬停重绘扩散。
   - 修复三处已验证缺陷：`Follow` 开启同步清空 `highlightedSeq`；`Filter @agent` 采用大小写不敏感匹配并保留原始展示名；`derived-overview` 与 `graph-timeline` 复用 `protocol` 的 `stripCode`/`parseMentions` 跳过代码块与行内反引号内的误匹配。

4. **共享原语收口、全插槽错误边界与无障碍统一**：
   - 统一导出 `SwarmIcons`、自带 CSS Module（支持块级与 phrasing 双模式）的 `BoardMarkdown`、复用渲染协议的 `BoardWakeNotice`，以及 `resolveMemberDisplayState` / `canOpenWorkerChat` / `workerChatResourceUri` 成员展示契约（修复 `SwarmStatusBar` 状态属性漂移与 Overview 状态枚举直出）。
   - 新增 `SlotErrorBoundary` 包裹 `mount.ts` 注册的全部 DSH 插槽（`priority: -10` 的 `turn-trigger` 崩溃时降级为安全纯文本触发块以保底不丢内容）；补齐全部 CSS `@media (prefers-reduced-motion: reduce)`、`:focus-visible` 焦点环、Graph SVG 无障碍名称（`<svg aria-label>` 与 `<title>`）及可键盘聚焦激活的拓扑连线，并删除已废弃的 `SwarmTurnTailCard` 及全部 13 个死词条。

## Consequences

- `client/lib/` 每一层的依赖边界、演练场隔离与零评论规则均由工具链自动化守卫，生产产物仅打包最小运行时与真实协同视图。
- 长消息板滚动、频繁悬停与高频率唤醒卡片均实现局部渲染与故障隔离，同时用户偏好跨刷新与同页切换保持稳定可预期。
