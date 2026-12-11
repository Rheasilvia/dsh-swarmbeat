# 04: 重构 Host DSH 适配器、插件注册与顶层入口

**What to build:** 将剩余宿主运行层（DSH Cordis 适配器协作者、工具与命令插件定义、后台服务、HTTP API、**会话投影（SessionProjection `agySwarm`）** 与配置）按职责重组到 `src/host/`，把顶层薄入口与全量后端/集成测试对齐至新目录结构与 `@host` 别名。

**Blocked by:** 03 (重构 Host 领域引擎目录并迁出 Scripted 测试仿真器)

**Status:** ready-for-agent

- [ ] 将原 `host` 包内文件重组至 `src/host/`：GoF 适配器协作者归入 `src/host/adapter/`（去 `dsh-` 前缀并暴露 `src/host/adapter/index.ts`），工具与命令插件归入 `src/host/plugins/`，宿主核心模块 `service.ts`、`http-api.ts`、`projection.ts`、`config.ts` 与公开入口 `index.ts`、`tools.ts`、`commands.ts` 置于 `src/host/`。
- [ ] 更新顶层宿主入口 `src/index.ts`、`src/tools.ts`、`src/commands.ts` 经 `@host` 体系委托导入，删除残留的旧包 `host` 目录。
- [ ] 将宿主单元测试与根目录集成/打包测试迁入 `tests/host/` 与 `tests/integration/`，所有导入切换至 `@host` / `@host/*`。
- [ ] 更新 `.dependency-cruiser.cjs`（包含 `host` 内部子域单向 DAG 规则）与 `vitest.config.ts`，执行 `pnpm run check` 全项通过。
