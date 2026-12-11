# Specification: DSH 三域架构重组、前端特性分层、`@` 别名与严密守卫

**Status:** ready-for-agent

## Problem Statement

完成 ADR-0008 至 ADR-0011 的演进后，`dsh-agy-swarm` 的核心协作能力与状态管理已相对成熟，但仓库目录结构与插件规范存在以下摩擦：

1. **包结构与 DSH 官方插件风格不一致**：全部模块嵌套在 `src/packages/<name>/lib/` 中，并多出一层 `src/client.ts` 薄转发；`icon.svg` 留在根目录且 `package.json#exports` 存在冗余 `./icon` 导出。
2. **文件前缀平铺导致导航成本高**：按照 GoF 拆分后的编排器协作者、DSH 适配器协作者以及消息板、唤醒引擎内部文件仍平铺在同级目录，依赖文件名前缀（`orchestrator-*`、`dsh-*`、`board-*`、`wake-*`）而非语义子目录表达内聚关系。
3. **非生产代码混杂在 `src/` 内**：`ScriptedSwarmAdapter` 仿真测试器、`SwarmPlaygroundWorkbench` 演练场、共用场景夹具、各包单元测试以及 126 行巨型 `client/testing.ts` barrel 均驻留于源码树中，既增加包体积与类型声明污染风险，又削弱了真实边界测试纪律。
4. **前端特性半内聚且状态与 React 钩子混层**：除已分目录的看板与图谱视图外，对话卡片与会话面板组件仍散落于视图顶层；框架无关的状态机与 React Hook 同处状态层，缺少清晰的钩子适配层。
5. **跨模块导入使用 `#` 前缀且守卫依赖目录深度**：团队希望采用前端更熟悉的 `@` 路径别名（`@shared`、`@host/*`、`@client/*`、`@fixtures/*`），同时必须保证发布到 npm 的 `.d.ts` 类型声明不携带未解析的别名并升级为显式入口白名单守卫。

## Solution

依据 [ADR-0012](../../docs/adr/0012-dsh-three-domain-layout-at-aliases-and-strict-guardrails.md) 执行一次按影响面分批推进的 Expand–Contract 大范围重构：

- **重构为 DSH 三域布局**：移除 `src/packages/` 与 `lib/` 包装层，将 `src/` 收拢为 `shared/`（纯同构叶模块）、`host/`（Node 运行时各领域与 GoF 子目录）、`client/`（前端六层特性优先结构）及顶层宿主薄入口；移除多余的 `src/client.ts` 薄转发，让动态客户端插件入口直连 `src/client/index.ts`。
- **资产与 DSH Manifest 对齐**：将图标迁入 `assets/icon.svg`，修正 `package.json` 导出与打包白名单，清理冗余 `./icon` 导出。
- **纯净源码边界**：将全部测试统一归口至 `tests/`，将仿真测试适配器（Scripted）迁至 `tests/host/`，将共用场景夹具迁至中立的 `tests/fixtures/`，将演练场完整迁至根目录 `playground/src/`，删除巨型 `testing.ts` barrel 与无生产调用的薄脚手架模块（描述符与清单壳）。
- **前端六层与 `@` 别名工具链**：拆分纯状态层与 `hooks/` 层、按特性归拢全部前端视图；在 `tsconfig.json` 配置 `@` 路径别名，启用 Vite 8 / Vitest 原生 `resolve.tsconfigPaths` 并升级 `tsdown` 声明打包以杜绝 `.d.ts` 别名泄漏；最终在 `.dependency-cruiser.cjs` 与 `.oxlintrc.json` 中固化显式入口白名单、运行时隔离与单向 DAG 守卫。

## User Stories

1. As a plugin maintainer, I want `src/` to follow DSH's three-domain runtime layout (`shared`, `host`, `client`) with zero `packages/` or `lib/` wrapper folders, so that the repository structure matches DSH ecosystem conventions at a glance.
2. As a plugin maintainer, I want `icon.svg` stored under `assets/` with cleaned `package.json` icon exports, so that the repository root stays tidy while remaining compliant with DSH manifest validation.
3. As a DSH host integrator, I want `package.json` client export and bundle build to target the client module directly without an intermediate pass-through shim, so that runtime loading and published declarations are straightforward.
4. As a backend developer, I want GoF collaborators in the orchestrator and DSH adapter grouped into semantic subdirectories without repetitive file name prefixes, so that related collaborators live together and navigation requires less reading friction.
5. As a backend developer, I want unused bootstrap descriptor and manifest scaffolding deleted and single-use workspace helpers inlined, so that every module in `src/` earns its keep under the deletion test.
6. As a frontend developer, I want React-free state machines separated from React hooks (`hooks/`), shared UI primitives separated into `components/`, and all feature views grouped into `features/` (`board`, `graph`, `chat`, `session`), so that framework boundaries and feature colocation are explicit.
7. As a frontend developer, I want `SwarmPlaygroundWorkbench` and playground-specific locales/preferences hosted completely in the root `playground/` workspace, so that production client code has zero playground coupling or isolation workarounds.
8. As a test author, I want all unit, component, and integration tests consolidated under `tests/` and the scripted simulation adapter relocated out of `src/`, so that `src/` contains 100% production code and published declaration bundles contain zero test types.
9. As a test author, I want shared scenario fixtures hosted in a neutral `tests/fixtures/` location reusable by both `playground/` and client tests, so that neither depends on the other.
10. As a test author, I want behavioral UI tests to exercise real client seams (`sync`, `prefs`, `ui`) rather than a 126-line `testing` mega-barrel, while pure logic unit tests directly verify `domain` and `state` modules under explicit guardrail allowlists.
11. As an engineer consuming or developing in this repo, I want `@`-prefixed path aliases (`@shared`, `@host/*`, `@client/*`, `@fixtures/*`) backed by bundled declaration output, so that imports feel idiomatic in modern TypeScript and Vite without leaking unresolved aliases into published `.d.ts` files.
12. As an AI coding agent, I want `dependency-cruiser` to enforce explicit public entrypoints, runtime isolation (`node:*` and `react` bans), host/client DAGs, and zero deep relative imports mechanically, so that architectural drift fails `pnpm run check` immediately.

## Implementation Decisions

- **顶层三域与深度模块（Deep Module）布局**：保留 `src/` 顶层 DSH 宿主入口代理（主入口、工具插件、命令插件、CSS Module 类型声明），取消 `src/packages/` 与各模块内 `lib/` 包装；`src/` 下按 `shared/`（同构协议叶模块）、`host/`（Node 运行时：**消息板（Board）**、唤醒引擎、工作区管理、编排器及其 `orchestrator/` 协作者子目录、DSH 适配器子目录、工具/命令插件子目录、宿主服务与 HTTP/投影模块）与 `client/`（动态客户端插件）划分。
- **动态客户端插件（Dynamic Client Plugin）直接入口**：移除外层客户端透传文件，`tsdown` 直接以客户端主入口打包产物，并使 `package.json` 的客户端导出类型指向对应的客户端声明入口；保留仅限内部使用的窄缝隙（`sync`、`prefs`、`ui`）服务演练场与测试，绝不进入 `package.json#exports`。
- **资产与发布清单**：将插件图标移至 `assets/` 并更新 `package.json` 的 `icon`、`files` 以及子插件图标导出路径，删除重复的根路径导出条目。
- **前端六层特性架构**：严格按 `domain/`（含 `locales/`）→ `state/`（拆为 `board-sync/` 与 `preferences/`，禁止引入 React）→ `hooks/` → `components/` → `features/`（`board/`、`graph/`、`chat/`、`session/`）→ `dsh/` 组织；演练场全量迁入根目录 `playground/src/`，共用场景夹具独立置于 `tests/fixtures/`。
- **剔除冗余薄模块与大 Barrel**：移除 **消息板** 与唤醒引擎的无生产调用描述符、编排器运行脚手架清单，内联工作区模式辅助函数；移除 `client/testing` 大 barrel，改由真实界面缝隙与白名单直测纯逻辑分层覆盖。
- **`@` 路径别名与声明发布机制**：采用 `tsconfig.json` `paths` 统一声明 `@shared`、`@shared/prompts`、`@host`、`@host/*`、`@client`、`@client/*` 及 `@fixtures/*`；利用 Vite 8 与 Vitest 4 原生 `tsconfigPaths` 解析，升级 `tsdown` CSS Module 解析插件支持 `@` 别名，并通过 `tsdown` 内置 `rolldown-plugin-dts`（仅输出声明模式）打包 `lib/types/`，确保发布包声明零别名残留；最后在收口阶段清除 `package.json#imports`（`#`）。
- **显式白名单守卫**：`.dependency-cruiser.cjs` 枚举各模块公开入口白名单，强制执行 `shared`/`client` 禁用 Node 内置模块、`shared` 零外部域依赖、`host` 与 `client` 双向隔离、`host` 内部子域单向依赖、`client` 六层单向依赖及 `domain`/`state` 禁用 React、演练场禁用宿主与生产客户端入口、`tests/client/unit/` 仅限直测 `domain`/`state`；`.oxlintrc.json` 对 `src/` 下全部模块强制 `max-lines: 400` 与禁止 `../../*`。

## Testing Decisions

1. **接缝 1 — 静态架构、边界与卫生守卫**：通过 `pnpm run verify:no-comments`、`pnpm run lint:boundaries`、`pnpm run lint` 与 `pnpm run typecheck` 验证显式白名单边界、三域与六层单向 DAG、运行时禁令（无 `node:*` / 无 `react` 越界）、400 行上限及零注释策略（含图标 SVG）。并在最终收口票中通过临时植入违规依赖验证新规则真实拦截后再还原。
2. **接缝 2 — 打包产物与声明发布契约**：通过 `pnpm run build`、`pnpm run build:playground` 与 `bundle.test.ts` 验证全部宿主/客户端产物、`assets/icon.svg` 与 `lib/types/**/*.d.ts` 完整产出；**机械断言所有已生成 `.d.ts` 文件不包含任何未解析的 `@shared`/`@host`/`@client`/`@fixtures` 导入路径**，并断言 `lib/client.js` 不包含演练场代码、`SWARM_SCENARIO_FIXTURES`、`axe-core` 或 Node 内置模块。
3. **接缝 3 — 全量行为与无障碍回归**：通过 `pnpm run test` 完整覆盖 `tests/shared/`、`tests/host/`（含迁出的 `ScriptedSwarmAdapter` 场景测试）、`tests/client/`（含纯领域/状态单元测试、真实边界组件交互测试与 `axe-core` 无障碍校验）以及 `tests/integration/`。

## Out of Scope

- 修改后端 `/api/agy-swarm/*` HTTP/SSE 接口契约或 Tier 2 磁盘持久化格式（`board.jsonl`、`members.json`、`runtime.json`、`view.json`）。
- 修改 `cordis.patch.yml` 中的 Cordis 插件 ID 或对外注册的 `dsh-agy-swarm`、`dsh-agy-swarm/tools`、`dsh-agy-swarm/commands`、`dsh-agy-swarm/client` 公开导出名。
- 修改任何 UI 视觉样式、交互逻辑或现有协作协议/状态机行为。

## Further Notes

本重构属于跨越全仓路径别名与目录结构的 **Wide Refactor**，采用 Expand–Contract（扩充→分域迁移→收口）策略拆分为 7 张串行与可并行组合的 Ticket：先在 Ticket 01 扩充 `@` 别名与打包声明工具链（兼容旧 `#` 别名），再按 `shared` → `host`（引擎层 → 适配与入口层）与 `client`（六层架构 → 演练场迁出）两条主线依次迁移，最后在 Ticket 07 清除旧结构与 `#` 别名并锁定严格守卫，确保每张 Ticket 交付时 `pnpm run check` 均保持全绿。
