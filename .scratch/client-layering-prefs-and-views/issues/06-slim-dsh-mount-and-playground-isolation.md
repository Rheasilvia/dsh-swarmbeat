# 06: 精简 `dsh/mount.ts` 与全插槽错误边界 + 演练场 CSS Module 与语言/主题持久化

**What to build:** 收口 `lib/dsh/`（迁移 UserText 规则至 `user-text-rules.ts`、新增 `slot-wrappers.ts` 提供 `withSlotErrorBoundary`（含 `turn-trigger` 纯文本安全保底）与通用 `useSessionSwarmProjection`），在 `mount.ts` 创建并随 Cordis scope 销毁 `UiPreferencesStore`，并将 `SwarmPlaygroundWorkbench` 全部内联样式迁至 CSS Module，联动 `playgroundPrefsStore` 与 `html[lang]`。

**Blocked by:** 04, 05

**Status:** done

- [x] 新建 `lib/dsh/user-text-rules.ts` 与 `lib/dsh/slot-wrappers.ts`，精简 `mount.ts`（删除透传包装、所有注册插槽包一层 `SlotErrorBoundary`、清理 scope 时同时释放 `syncStore` 与 `uiPrefsStore`）。
- [x] 完成 `lib/playground/SwarmPlaygroundWorkbench.module.css`，移除工作台全部 15 处内联 `style={{ ... }}`，在 `playground/src/App.tsx` 与 `SwarmPlaygroundWorkbench` 接入双偏好存储、`prefers-color-scheme` 初始解析及 `document.documentElement.lang` 同步。
- [x] 补齐 `mount.ts` 插槽故障隔离（含 `turn-trigger` 抛错纯文本保底）、`uiPrefsStore` 释放、演练场无内联样式及 `html[lang]` 同步测试；完成 `pnpm run check`、`prettier --check` 与双轴 `/code-review`。
