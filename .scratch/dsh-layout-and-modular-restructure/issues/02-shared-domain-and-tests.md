# 02: 迁移共享协议层至 `src/shared/` 与 `tests/shared/`

**What to build:** 将同构共享协议模块剥离 `src/packages/` 与 `lib/` 包装后迁入 `src/shared/`，协议单测迁入 `tests/shared/`，全仓所有跨包协议引用统一切换为 `@shared` 与 `@shared/prompts` 并锁定共享层的零 Node / 零 React 守卫。

**Blocked by:** 01 (资产迁移、DSH Manifest 对齐与 `@` 别名工具链扩充)

**Status:** ready-for-agent

- [ ] 将协议源码迁至 `src/shared/`（含 `index.ts`、`prompts.ts`、`prompts/*.json` 及内部协作模块），移除 `src/packages/protocol/`，并在 `tests/shared/` 落位协议测试。
- [ ] 将全仓（含 `host` 侧、`client` 侧、集成测试与构建配置）对 `#protocol` / `#protocol/prompts` 的引用统一迁移为 `@shared` / `@shared/prompts`。
- [ ] 更新 `vitest.config.ts`、`tsconfig.json`、`tsconfig.build.json` 与 `.dependency-cruiser.cjs` 对 `src/shared/` 的扫描与边界规则（强制纯叶模块、禁止引入 `node:*` 与 `react`、禁止绕过 `index.ts` / `prompts.ts` 导入内部文件）。
- [ ] 执行 `pnpm run check` 全项通过（包含 `build` 产物声明零 `@shared` 泄漏校验）。
