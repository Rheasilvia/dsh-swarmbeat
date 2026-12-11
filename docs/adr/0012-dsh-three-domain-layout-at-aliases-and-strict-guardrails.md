# ADR 0012: DSH Three-Domain Layout, `@` Path Aliases, Feature-First Client, and Explicit Guardrails

- **Status**: Accepted
- **Date**: 2026-12-11
- **Deciders**: `dsh-agy-swarm` maintainers
- **Supersedes**: ADR-0001 Decision 2 (`Flat Deep Modules under src/packages/`)
- **Amends**: ADR-0009, ADR-0010, ADR-0011

## Context

在完成 ADR-0008 至 ADR-0011 的多轮重构后，`dsh-agy-swarm` 在包结构、前后端分层与构建风格上仍存在六类结构性摩擦：

1. **`src/packages/*/lib/` 多层嵌套与官方 DSH 插件风格割裂**：7 个子包统一套在 `src/packages/<name>/lib/` 下，而官方 DSH 插件（如 `dsh-experimental-liveshare`、`dsh-deepseek-chat-import`）直接以运行时域组织 `src/`；同时根目录还保留了多余的 `src/client.ts` 薄转发。
2. **文件名前缀平铺（Prefix-Stutter）**：尽管 ADR-0011 已将编排器与 DSH 适配器拆分为 GoF 协作者，但 `orchestrator-*`（7 个）、`scripted-*`（5 个）、`dsh-*`（6 个）、`board-*`（8 个）与 `wake-*`（3 个）仍平铺在各 `lib/` 目录中，缺少按 GoF 协作者或职责划分的语义子目录。
3. **测试代码、仿真夹具与薄脚手架混入 `src/`**：`ScriptedSwarmAdapter` 及 4 套仿真场景、`SwarmPlaygroundWorkbench`、演练场词典/偏好、共用场景夹具以及 126 行巨型 `client/testing.ts` barrel 均驻留在 `src/` 下，既拉宽了生产声明与源码树，又需要额外的隔离特例规则；同时 `board/wake` 的 `descriptor.ts`、`swarm/manifest.ts` 与 9 行 `workspace/modes.ts` 属于无生产调用的极薄脚手架模块。
4. **前端特性半分组、状态/Hook 混放**：`client/lib/views/` 中 `board/` 与 `graph/` 已按特性内聚，但仍有 7 组视图文件散落在 `views/` 顶层；`state/` 同时混放纯状态机与 React Hook（`useBoardSync.ts` 与混导 Hook 的 `ui-preferences-store.ts`）。
5. **根目录图标与冗长导出**：`icon.svg` 位于仓库根目录，且 `package.json#exports` 多配了一条与根 `icon` 重复的 `"./icon"` 导出。
6. **路径别名偏离前端习惯**：`package.json` `"imports"` 采用 `#` 前缀，而前端开发更熟悉 `@` 前缀（`@shared`、`@host/*`、`@client/*`、`@fixtures/*`）；直接切换到 `tsconfig.json` `paths` 若不配合声明打包会导致已发布 `.d.ts` 泄漏未解析别名。

本 ADR 在保留 **ADR-0001** 第 1、3、4 项核心决策（单根 DSH Bundle、独立 Vite 8 演练场、机械化零注释策略）的基础上，统一确定面向 DSH 插件惯例与现代前端工程实践的目标架构。

## Decisions

### 1. DSH 运行时三域布局（`src/{shared,host,client}/`），取消 `src/packages/` 与 `lib/`

- **`src/` 100% 只含生产代码**：顶层保留薄宿主入口（`src/index.ts`、`src/tools.ts`、`src/commands.ts`、`src/css-modules.d.ts`）与三大运行时域：
  - `src/shared/`：纯同构叶模块（协议类型、常量、角色策略、成员生命周期状态机、提及解析、提示词构建、线缆 Zod Schema），严禁引入 `node:*` 与 `react`。
  - `src/host/`：Node 运行时后端与插件实现，按领域与 GoF 协作者拆分子目录——`board/`、`wake/`、`workspace/`、`swarm/`（含 `orchestrator/` 子目录）、`adapter/`（DSH Cordis 适配器及策略/组合器/目录/注册表）、`plugins/`（工具与命令插件定义），以及 `service.ts`、`http-api.ts`、`projection.ts`、`config.ts`、`index.ts`、`tools.ts`、`commands.ts`。剥离 `board-`、`wake-`、`orchestrator-`、`dsh-` 等冗余前缀。
  - `src/client/`：浏览器端动态插件。**删除多余的 `src/client.ts` 薄转发**，由 `tsdown` 直接以 `src/client/index.ts` 作为入口构建 `lib/client.js`，并将 `package.json#exports["./client"].types` 对齐至 `./lib/types/client/index.d.ts`。
- 仍严格遵守客户端导出纪律：`src/client/index.ts` 仅导出 Cordis 动态加载所需的 `{ inject, apply }`；为 `playground/` 与测试保留窄内部缝隙 `src/client/{sync,prefs,ui}.ts`（不写入 `package.json#exports`）。

### 2. 根目录资产收整与 DSH Manifest 清理

- 将 `icon.svg` 迁至 `assets/icon.svg`，同步更新 `package.json` 的 `"icon"`、`"files"` 以及子插件导出 `"./tools/icon"`、`"./commands/icon"` 指向 `./assets/icon.svg`。
- 移除 `package.json#exports` 中冗余的 `"./icon"` 导出，仅保留根 `"icon"` 字段与子入口 `<specifier>/icon`（与 `@deepseek-ai/dsh-package-manifest` 一致）。

### 3. 前端六层特性优先架构（`src/client/`）与独立演练场

- 将客户端内部重组为严格单向的六层结构，明确分离框架无关状态与 React 适配：
  1. `domain/`（无 React，含 `locales/{index,en,zh}.ts`）
  2. `state/`（**无 React**，拆分为 `board-sync/` 与 `preferences/` 纯状态机与存储引擎）
  3. `hooks/`（`useBoardSync.ts`、`useUiPreferences.ts`）
  4. `components/`（共享 UI 原语与 `tokens.module.css`）
  5. `features/`（按特性内聚：`board/`、`graph/`、`chat/`、`session/`）
  6. `dsh/`（DSH 插槽装配、活动源与命令规则）
- 将 `SwarmPlaygroundWorkbench`（含样式）、`playground-locales` 与 `playground-preferences` 彻底迁出 `src/client/` 至根目录 `playground/src/`，**删除 `src/client/preview.tsx`**；演练场仅通过 `@client/{ui,prefs,sync}` 与 `@fixtures/swarm-scenarios` 装配，不再需要依赖客户端包内的隔离特例。

### 4. 纯净测试隔离、中性夹具、去 Barrel 与删减薄脚手架

- **测试统一迁至根目录 `tests/`**：按 `tests/shared/`、`tests/host/`、`tests/client/`（含 `unit/`、`helpers/` 与组件行为/无障碍测试）、`tests/integration/` 组织。
- **迁出 `ScriptedSwarmAdapter` 与共享夹具**：将 `ScriptedSwarmAdapter` 及 4 套仿真场景从 `src/` 迁至 `tests/host/swarm/scripted/`；将 4 套共享场景夹具迁至独立中立目录 `tests/fixtures/swarm-scenarios/`（经 `@fixtures/swarm-scenarios` 供 `playground/` 与 `tests/client/` 平等复用，消除反向依赖）。
- **删除 126 行 `client/testing.ts` 大 barrel**：组件与集成测试一律走真实边界 `@client/{sync,prefs,ui}`；纯算法与纯状态机单测统一收归 `tests/client/unit/` 并由 `.dependency-cruiser.cjs` 显式放行直测 `@client/domain/*` 与 `@client/state/*`。
- **删除无生产调用的薄脚手架**：删除 `board/descriptor.ts`、`wake/descriptor.ts` 与 `swarm/manifest.ts` 及其仅用于自测的导出；将 9 行 `workspace/modes.ts` 内联回 `workspace/manager.ts`。

### 5. `@` 路径别名（`tsconfig.json#paths`）与声明发布安全

- 使用 `tsconfig.json` `compilerOptions.paths` 统一配置 `@shared`、`@shared/prompts`、`@host`、`@host/{tools,commands,board,wake,workspace,swarm,adapter}`、`@client`、`@client/{sync,prefs,ui}`、`@client/{domain,state,hooks,components,features,dsh}/*` 及 `@fixtures/*`，替代 `package.json#imports`（`#`）。
- 构建与测试工具链零新增外部依赖：
  - Vite 8 / Vitest 4 启用原生 `resolve.tsconfigPaths: true`（测试与演练场共享同一配置解析）。
  - 更新 `tsdown.config.ts` 的 `createClientCssPlugin` 支持解析 `@client/*` CSS Module。
  - 升级 `build:types`（利用 `tsdown` 内置 `rolldown-plugin-dts` 开启 `emitDtsOnly: true` 与 `sourcemap: true`）打包生成 `lib/types/`，由 `tests/integration/bundle.test.ts` 机械断言全部产出 `.d.ts` 文件中**零未解析的 `@shared` / `@host` / `@client` / `@fixtures` 别名泄漏**。

### 6. 显式入口白名单（Explicit-Allowlist）深模块守卫

- 升级 `.dependency-cruiser.cjs`，以“显式声明各模块公开入口白名单”替代单纯按 `src/packages/<name>/` 深度判定，强制执行：
  - **私有内部隔离**：跨模块与来自 `tests/`（`tests/client/unit/` 白名单直测 `domain/` 与 `state/` 除外）及 `playground/` 的导入只能命中显式公开入口。
  - **三域与运行时隔离**：`shared/` 与 `client/` 禁止引入 `node:*`；`shared/` 为纯叶模块；`host/` 与 `client/` 双向隔离；`host/` 内部严格单向 DAG（`board`/`workspace` → `wake` → `swarm` → `adapter`/`service`/`http-api`/`plugins`）。
  - **客户端六层单向依赖**：`domain/` → `state/` → `hooks/` → `components/` → `features/` → `dsh/`，且 `domain/` 与 `state/` 禁止引入 `react`。
  - **演练场隔离**：`playground/` 禁止引入 `src/client/index.ts`、`src/client/dsh/` 与 `src/host/`。
- `.oxlintrc.json` 同步在 `src/**/*.{ts,tsx}` 上实施 `max-lines: 400` 与 `no-restricted-imports`（禁止 `../../*`）。

## Considered Options

1. **顶层骨架**：保留 `src/packages/*` vs 取消包装层并向官方 DSH 插件风格靠拢。选择后者，使生产源码树直观表达 DSH 的 `shared / host / client` 运行时边界。
2. **图标位置**：保留根 `./icon.svg` 对齐 27 个官方插件 vs 迁入 `assets/icon.svg`。`dsh-package-manifest` 仅要求 relative path ≤ 256 KiB 且 realpath 位于包目录内，选择迁入 `./assets/icon.svg` 以保持仓库根目录整洁，并保留此权衡记录避免后续误改回根目录。
3. **路径别名风格**：保留 Node 原生 `#` subpath imports vs 切换前端惯用的 `@` 别名。选择 `@` 别名并配合 `rolldown-plugin-dts` 打包 `.d.ts` 与 `bundle.test.ts` 泄漏断言，兼顾前端可读性与 npm 包声明发布安全。

## Consequences

- `src/` 成为 100% 纯生产目录，测试、仿真器与演练场全部与生产实现解耦。
- 所有模块以清晰的 GoF / React 特性子目录代替前缀平铺，并由 `.dependency-cruiser.cjs`、`oxlint` 与 `bundle.test.ts` 机械守卫单向依赖与声明安全。
- `GLOSSARY.md` 中“深度模块（Deep Module）”词条同步脱离具体 `src/packages/` 路径实现绑定，改为机制定义。
