# 05: 重构 Client 六层架构、特性目录与测试重构

**What to build:** 将浏览器 **动态客户端插件（Dynamic Client Plugin）** 迁入 `src/client/` 的六层特性优先架构，去除 `src/client.ts` 薄转发使构建与包导出直连 `src/client/index.ts`，拆分纯状态与 React Hook 层并按特性归拢全部视图，同时删除巨型 `client/testing.ts` barrel、中立化共用场景夹具并把前端测试迁入 `tests/client/`。

**Blocked by:** 02 (迁移共享协议层至 `src/shared/` 与 `tests/shared/`)

**Status:** ready-for-agent

- [ ] 将客户端源码按严格单向六层结构落位至 `src/client/`：`domain/`（无 React，含 `locales/`）、`state/`（无 React，`board-sync/` 与 `preferences/`）、`hooks/`（Board Sync 与 UI Prefs 钩子）、`components/`（共享原语与 `tokens.module.css`）、`features/`（`board/`、`graph/`、`chat/`、`session/`）与 `dsh/`。
- [ ] 删除多余的 `src/client.ts` 薄转发；更新 `tsdown.config.ts` 与 `package.json#exports["./client"]` 直接指向 `src/client/index.ts` 与 `./lib/types/client/index.d.ts`（同时保持 `src/client/index.ts` 仅导出 `{ inject, apply }`）。
- [ ] 收敛内部未发布入口为 `src/client/{sync,prefs,ui}.ts` 并彻底删除 126 行 `testing.ts` barrel；将 4 套共用场景夹具迁至独立中立的 `tests/fixtures/swarm-scenarios/`（`@fixtures/swarm-scenarios`）。
- [ ] 将全部前端测试迁至 `tests/client/`（纯算法与纯状态机单测归入 `tests/client/unit/` 并直测 `@client/domain/*` 与 `@client/state/*`，组件行为与无障碍测试经 `@client/{sync,prefs,ui}` 导入），更新 `vitest.config.ts` 与 `.dependency-cruiser.cjs` 客户端规则，执行 `pnpm run check` 全项通过。
