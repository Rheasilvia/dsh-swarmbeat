# 07: Contract 收口——清除旧结构与 `#` 别名、锁定最终守卫与文档

**What to build:** 执行 Expand–Contract 的最终收口：彻底清理遗留 `src/packages/` 目录及 `package.json` 的 `#` 别名配置，锁定全部显式入口白名单守卫、`oxlint` 规则与 `vitest` 覆盖率配置，更新工程文档并用违规负向测试验证边界规则真正生效。

**Blocked by:** 04 (重构 Host DSH 适配器、插件注册与顶层入口), 06 (迁出独立演练场至根目录 `playground/src/`)

**Status:** ready-for-agent

- [ ] 确认全仓无任何旧路径或 `#` 别名残留后，删除空余的 `src/packages/`（含 `src/packages/README.md`）与 `package.json` 的 `"imports"` 字段，并清理 `tsconfig.json` 中已不再使用的旧包映射。
- [ ] 锁定 `.dependency-cruiser.cjs` 最终规则：显式公开入口白名单、三域隔离（`shared` 与 `client` 零 `node:*`）、`host` 子域 DAG、`client` 六层单向依赖（`domain` 与 `state` 零 `react`）、演练场隔离及 `tests/client/unit/` 窄放行。
- [ ] 同步收紧 `.oxlintrc.json`（将 `max-lines: 400` 覆盖全部 `src/**/*.{ts,tsx}`、保持禁用 `../../*` 与更新豁免路径）及 `vitest.config.ts` 的 `coverage.include` / `projects` 路径；更新 `AGENTS.md` 与 `README.md` 指向新目录结构与 `@` 别名规范。
- [ ] 实测负向验证边界守卫（临时注入越界内部导入与违规运行时依赖，确认 `pnpm run lint:boundaries` 报错后还原），最终执行完整 `pnpm run check`（全 7 步）及 `pnpm run format:check` 全部通过。
