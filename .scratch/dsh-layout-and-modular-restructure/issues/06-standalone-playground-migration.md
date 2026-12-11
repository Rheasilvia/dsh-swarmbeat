# 06: 迁出独立演练场至根目录 `playground/src/`

**What to build:** 将演练场工作台视图、演练场词典与演练场偏好存储从 `src/client/` 彻底迁入根目录 `playground/src/`，移除客户端包内的 `preview` 入口与演练场子目录，使演练场与前端生产包完全解耦。

**Blocked by:** 05 (重构 Client 六层架构、特性目录与测试重构)

**Status:** ready-for-agent

- [ ] 将 `SwarmPlaygroundWorkbench`（含样式）、`playground-locales` 与 `playground-preferences` 完整迁至根目录 `playground/src/`，删除 `src/client/preview.tsx` 及 `src/client/` 下的演练场目录。
- [ ] 更新 `playground/src/App.tsx` 与工作台组件仅经 `@client/{ui,prefs,sync}` 与 `@fixtures/swarm-scenarios` 装配，不触发 `src/client/index.ts`、`src/client/dsh/` 或任何 `src/host/` 模块。
- [ ] 更新 `.dependency-cruiser.cjs` 演练场隔离规则与 `tsconfig.json`（移除失效的旧预览/演练场映射）。
- [ ] 执行 `pnpm run build:playground`、确认 `bundle.test.ts` 验证生产客户端包零演练场与零夹具残留，并跑通 `pnpm run check`。
