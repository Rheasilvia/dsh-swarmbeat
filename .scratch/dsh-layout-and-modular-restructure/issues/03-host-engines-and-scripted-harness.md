# 03: 重构 Host 领域引擎目录并迁出 Scripted 测试仿真器

**What to build:** 将 **消息板（Board）**、唤醒引擎、工作区管理与编排器迁入 `src/host/` 对应子目录（去除 `lib/` 与冗余文件前缀，按 GoF 协作者归组编排器内部），删除无生产调用的薄脚手架模块，并将 `ScriptedSwarmAdapter` 及仿真场景连同单元测试迁入 `tests/host/`。

**Blocked by:** 02 (迁移共享协议层至 `src/shared/` 与 `tests/shared/`)

**Status:** ready-for-agent

- [ ] 迁出 `board`、`wake`、`workspace`、`swarm` 至 `src/host/{board,wake,workspace,swarm}/`，去除 `lib/` 包装层与 `board-`、`wake-`、`orchestrator-` 冗余前缀，并将编排器的 GoF 协作者归组到 `src/host/swarm/orchestrator/`。
- [ ] 删除无生产调用的 `board` / `wake` 描述符与 `swarm` 脚手架清单及其导出，将极薄的工作区模式辅助函数内联回工作区管理器。
- [ ] 将 `ScriptedSwarmAdapter` 与 4 套仿真场景从生产树迁至 `tests/host/swarm/scripted/`，并将四个领域子模块的单元测试全部迁入 `tests/host/`。
- [ ] 全仓引用切换至 `@host/board`、`@host/wake`、`@host/workspace`、`@host/swarm`，更新 `tsconfig.json`、`vitest.config.ts` 与 `.dependency-cruiser.cjs` 对应规则，执行 `pnpm run check` 全项通过。
