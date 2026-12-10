# 03: 收口共享原语、`SlotErrorBoundary`、统一成员展示状态与基础无障碍

**What to build:** 提取 `SwarmIcons`、自带 CSS Module（block + phrasing）的 `BoardMarkdown` 与共享 `BoardWakeNotice`，实现包裹全插槽的 `SlotErrorBoundary`，统一 `SwarmStatusBar` / `SwarmSessionSection` / `SwarmRunPanel` 的成员展示态与打开对话判定，并补齐动效降级与焦点环样式。

**Blocked by:** 01

**Status:** done

- [x] 新增 `lib/primitives/SwarmIcons.tsx`、`BoardMarkdown.tsx/.module.css`、`BoardWakeNotice.tsx/.module.css` 与 `SlotErrorBoundary.tsx/.module.css`，删除旧 `markdown.tsx` 及 3 份重复 Markdown CSS 与多份重复 SVG。
- [x] 更新 `SwarmTurnTriggerView`、`SwarmLegacyWakeBubble`、`SwarmStatusBar`、`SwarmSessionSection`、`SwarmRunPanel`、`SwarmCommandPill` 与 `SwarmChatCards` 消费共享原语与 `resolveMemberDisplayState` / `canOpenWorkerChat`，修复 `SwarmStatusBar` `data-state` 同步缺陷并补齐 `prefers-reduced-motion` 与 `:focus-visible`。
- [x] 补齐 `SlotErrorBoundary` 与状态同步单测，且 `pnpm run check` 全项通过。
