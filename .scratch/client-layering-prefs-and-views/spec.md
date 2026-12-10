# Specification: Wave 2 — 客户端目录分层、版本化偏好存储、虚拟化看板/图谱拆解与共享原语

**Status:** done

## Problem Statement

完成 Wave 1（`BoardSyncStore` 与共享 `protocol` 运行时 Schema）后，`src/packages/client/` 与 `playground/` 在可维护性、运行性能、状态持续性与无障碍方面仍存在四类结构性缺口：

1. **目录结构扁平且门面过宽**：`client/lib/` 内近 30 个模块无内部分层约束；`fixtures.ts`（773 行）与 15+ 条 `playground.*` 词典混入生产构建入口；`preview.tsx` 同时承担演练场入口与约 30 个测试导出；`mount.ts` 存在透传包装与重复投影选择逻辑。
2. **界面偏好在切换或刷新后丢失**：Graph 控制项、Board 自动跟随与 **协作运行面板（Swarm Run Panel）** 折叠状态会在页签卸载或页面重载时重置，且演练场缺少主题（含 `prefers-color-scheme`）、语言与场景持久化及 `html[lang]` 同步。
3. **大看板与图谱面板耦合过重并存在三处缺陷**：`SwarmBoardTab`（822 行）与 `SwarmGraphPanel`（693 行）混合纯派生、布局几何、滚动/回放控制与子面板视图；长消息列表缺少基于 `@tanstack/react-virtual` 的窗口虚拟化；悬停节点引起全图谱重渲染；`Follow` 开启未清除 `#seq` 高亮、按成员筛选区分大小写、且概览与图谱错误命中代码字面量内的 `[done]` / `@all`。
4. **重复展示实现、无错误边界与无障碍缺口**：SVG 图标、Markdown 样式与唤醒信封在多处复制；成员展示状态推导在 6 处不一致；宿主插槽（尤其是 `priority: -10` 的 `turn-trigger`）缺少 `ErrorBoundary` 兜底；CSS 缺少 `prefers-reduced-motion` 与部分 `:focus-visible` 规则，Graph SVG 连线不可键盘触发，并残留已淘汰的 `SwarmTurnTailCard` 与 13 个未使用词条。

## Solution

以 Wave 2（#3 + #4 + #5 + #6）一次性落地协调重构：

- **六层单向架构与门面收口**：在 `client/lib/` 建立 `domain/` → `state/` → `primitives/` → `views/` → `dsh/` 与隔离的 `playground/`，写入 `.dependency-cruiser.cjs` 规则强制校验；保留 `client/index.ts` 仅导出 `{ inject, apply }`；收口 `preview.tsx` 仅服务演练场，增设内部未发布入口 `client/prefs.ts` 与 `client/testing.ts`；将 `fixtures.ts`、`playground-locales.ts` 与 CSS Module 迁出生产包。
- **版本化 **客户端偏好存储（UI Preferences Store）****：构建可注入 `StorageAdapter` 的共享版本化存储引擎（Zod 校验、容错回退、`Object.is` 缓存、跨标签 `storage` 同步），以 `dsh-agy-swarm:ui-prefs:v1`（全局偏好 + LRU=16 `swarmId` 标签与折叠覆盖，严守 ADR-0003 不落盘领域事实）与 `dsh-agy-swarm:playground-prefs:v1` 双键完全隔离生产与演练场 Schema。
- **基于 `@tanstack/react-virtual` 的拆解与缺陷修复**：安装 `@tanstack/react-virtual` 至 `devDependencies`（生产继续通过 `PLATFORM_MODULES` 外置），拆分 `SwarmBoardTab` 为 `SwarmBoardFeed` / `SwarmMembersPane` / `SwarmOverviewPane`，抽离 `board-filter.ts` 与 `graph-layout.ts`，引入 `graphReplayReducer` 与 `SwarmGraphCanvas` 悬停局部化，并一并修复全部 3 处已验证缺陷。
- **共享原语、`SlotErrorBoundary` 与无障碍收口**：收敛 `SwarmIcons`、自包含 `BoardMarkdown`（block/phrasing 双模式）、共享 `BoardWakeNotice`、`resolveMemberDisplayState`/`canOpenWorkerChat` 与全插槽 `SlotErrorBoundary`（`turn-trigger` 保留安全纯文本降级）；删除 `SwarmTurnTailCard` 与死词条；补齐 `prefers-reduced-motion`、`:focus-visible`、SVG 无障碍命名与连线键盘交互。

## Key Interfaces & Contracts

- **StorageAdapter & VersionedStorageStore (`client/prefs.ts`)**：
  - `getItem(key) / setItem(key, value) / removeItem(key) / subscribeExternalChange?(key, listener)`
  - `createMemoryStorageAdapter(initial?)` 附带 `simulateExternalSet(key, raw)`；`createBrowserLocalStorageAdapter()` 全 `try/catch` 包裹并在 `dispose()` 时取消 `storage` 监听。
- **UiPreferencesStore (`client/prefs.ts`)**：
  - 键 `dsh-agy-swarm:ui-prefs:v1`，`version: 1`，`maxSwarms = 16`：
    - `graph`: `{ hideInactive, expandAll, pacing, speed }`
    - `board`: `{ follow }`
    - `swarms[swarmId]`: `{ activeTab?, runPanelOverride?: { phaseKey, open } }`
- **Domain Helpers (`lib/domain/`)**：
  - `resolveMemberDisplayState(member)` -> `'starting' | 'working' | 'waiting' | 'stopped' | 'killed' | 'paused' | 'done'`
  - `filterBoardMessages(annotated, { channel, quick, query })`（大小写不敏感按 `@agent` 匹配，`quick` 与 `channel` 为判别联合）
  - `deriveOverviewFromBoard` 与 `deriveGraphTimeline` 复用 `protocol` `stripCode` / `parseMentions`。

## Testing Decisions

1. **目录边界与打包产物检验**：`lint:boundaries` 强制校验六层单向依赖与无 React 渗透到 `domain/`；`tests/bundle.test.ts` 验证 `lib/client.js` 外置 `@tanstack/react-virtual` 且不含 `@tanstack/virtual-core`、`playground.*` 文案与 `SWARM_SCENARIO_FIXTURES`。
2. **版本化偏好存储接缝（`client/prefs`）**：通过 `createMemoryStorageAdapter` 验证默认值、持久化往返、损坏 JSON/结构/版本降级回退、自定义迁移、`QuotaExceededError` 安全容错、LRU=16 淘汰与最近访问续期、跨标签 `simulateExternalSet`、`Object.is` 引用稳定性与 `dispose()` 清理，以及演练场 `prefers-color-scheme` 解析。
3. **视图拆解、虚拟滚动、错误边界与演练场（`client/testing` & `client/preview`）**：验证 150 条消息在真实 `@tanstack/react-virtual` 下完成窗口裁剪（渲染卡片显著少于总条数）且支持 `#seq` 跳转高亮与 `Follow` 清除高亮；验证大小写混合 `@Alice` 筛选、代码字面量 `[done]`/`@all` 排除、`SwarmGraphPanel` 键盘连线激活与标签切换偏好保留、`SlotErrorBoundary` 兜底降级（含 `turn-trigger` 纯文本保底）、`SwarmStatusBar`/`SwarmSessionSection` 状态同步以及 `SwarmPlaygroundWorkbench` 语言同步与零内联 `style`。

## Out of Scope

- 修改后端 `/api/agy-swarm/*` HTTP/SSE 接口或 Tier 2 磁盘格式（ADR-0003）。
- 将任何 **消息板** 消息、`snapshot` 或 **成员表** 状态写入 `localStorage`。
- 在 `package.json` `exports` 中公开发布 `client/prefs`、`client/sync` 或 `client/testing`。
