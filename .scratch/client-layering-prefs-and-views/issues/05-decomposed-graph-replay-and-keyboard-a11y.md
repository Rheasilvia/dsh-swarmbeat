# 05: 拆解 `SwarmGraphPanel`、`graphReplayReducer`、`SwarmGraphCanvas` 与边键盘无障碍

**What to build:** 将 `SwarmGraphPanel` 拆分为 `lib/views/graph/SwarmGraphPanel.tsx` 与 `SwarmGraphCanvas.tsx`，以单一 `graphReplayReducer` 替代分裂回放/选中 state，将 `hoveredNodeId` 下沉至画布内部隔离重绘，将 `hideInactive`/`expandAll`/`pacing`/`speed` 接入 `UiPreferencesStore`，并为 SVG 添加无障碍名称及支持键盘 `Enter`/`Space` 激活的拓扑连线。

**Blocked by:** 02, 03

**Status:** done

- [x] 完成 `graphReplayReducer` 与独立 `SwarmGraphCanvas`（悬停局部化、`<svg role="img" aria-label>`、边 `role="graphics-symbol" tabIndex={0}` 与键盘激活）。
- [x] 将图谱回放控制项接入 `UiPreferencesStore`，跨 `Graph -> Board -> Graph` 标签切换后保留设置；补齐 `:focus-visible` 与 `prefers-reduced-motion` 样式。
- [x] 新增 SVG 可访问命名、键盘选边与偏好持久化测试，且 `pnpm run check` 全项通过。
