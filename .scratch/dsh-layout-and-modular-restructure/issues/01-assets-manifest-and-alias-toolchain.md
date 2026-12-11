# 01: 资产迁移、DSH Manifest 对齐与 `@` 别名工具链扩充

**What to build:** 将根图标迁入资源目录并清理 DSH 包清单的冗余导出，同时以 Expand 阶段方式在 `tsconfig.json`、Vite 8 / Vitest 4 与 `tsdown` 中启用 `@` 路径别名解析及安全声明打包，并在构建产物测试中增加 `.d.ts` 零别名泄漏与新图标路径的机械校验。

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] 将 `icon.svg` 移至 `assets/icon.svg`，更新 `package.json` 的 `icon`、`files` 及 `./tools/icon`、`./commands/icon` 导出指向 `./assets/icon.svg`，并移除冗余的 `"./icon"` 导出。
- [ ] 在 `tsconfig.json` 中增配 `@shared`、`@shared/prompts`、`@host`、`@host/*`、`@client`、`@client/*` 与 `@fixtures/*` 的 `paths` 映射（保留现有 `package.json` `"imports"` `#` 别名以确保既有代码持续绿灯）。
- [ ] 在 Vite 8 与 Vitest 4 配置中开启原生 `resolve.tsconfigPaths: true`；升级 `tsdown.config.ts` 的客户端 CSS Module 解析器以同时支持 `@` 别名，并将 `build:types` 切换为基于 `tsdown` 内置 `rolldown-plugin-dts`（`emitDtsOnly: true`）打包输出 `lib/types/`。
- [ ] 扩展包产物测试，机械断言 `lib/types/**/*.d.ts` 不含任何未解析的 `@shared` / `@host` / `@client` / `@fixtures` 别名导入，并校验 `assets/icon.svg` 存在且无注释；执行 `pnpm run check` 全项通过。
