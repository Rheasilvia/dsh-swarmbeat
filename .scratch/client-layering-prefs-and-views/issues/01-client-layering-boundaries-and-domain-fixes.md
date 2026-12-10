# 01: 建立 `client/lib/` 六层单向目录结构、移除死代码与修复纯领域缺陷

**What to build:** 将 `src/packages/client/lib/` 平铺文件迁入 `domain/`、`state/`、`primitives/`、`views/`、`dsh/` 与 `playground/` 六个受 `.dependency-cruiser.cjs` 约束的单向目录，新增内部未发布测试入口 `client/testing.ts` 收口 `preview.tsx` 导出，删除 `SwarmTurnTailCard` 与 13 个未使用词条，并抽离 `member-display.ts`、`board-filter.ts`、`graph-layout.ts` 一并修复大小写筛选与代码块误匹配 `@all`/`[done]` 缺陷。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `client/lib/` 下所有实现文件迁入六层子目录（顶层无游离源码），`.dependency-cruiser.cjs` 增补并强制校验客户端内部单向规则与 `domain/` 零 React 依赖。
- [x] 删除已废弃的 `SwarmTurnTailCard` 与 13 个未使用 locale key（含 11 个死词条与 2 个 `turnTail` 词条），将 `fixtures.ts` 与 `playground.*` 词典迁出生产 `locales.ts`，新增 `client/testing.ts` 并迁出 `client/tests/*.test.tsx` 对 `preview.tsx` 的非工作台依赖。
- [x] 完成 `member-display.ts`、`board-filter.ts`（大小写不敏感 `@agent` 筛选）、`graph-layout.ts`，并更新 `derived-overview.ts` / `graph-timeline.ts` 复用 `protocol` `stripCode`/`parseMentions` 与规范展示名；新增领域单测且 `pnpm run check` 全项通过。
