# 04: 接入 `@tanstack/react-virtual` 虚拟化消息板、拆分子面板并修复 `Follow` 高亮缺陷

**What to build:** 将 `@tanstack/react-virtual` 安装至 `devDependencies`，把 `SwarmBoardTab` 拆分为外壳及 `SwarmBoardFeed`、`SwarmMembersPane`、`SwarmOverviewPane` 子面板，接入 `UiPreferencesStore`（`board.follow`、`swarms[id].activeTab`、`SwarmRunPanel` 折叠覆盖），修复点击 `Follow` 不清空 `#seq` 高亮缺陷，并本地化 Overview 工作流状态标签。

**Blocked by:** 02, 03

**Status:** done

- [x] 安装 `@tanstack/react-virtual` 到 `devDependencies`（检查无残留 `pnpm-workspace.yaml`），更新 `tests/bundle.test.ts` 验证其保持外置且生产包无演练场残留。
- [x] 拆分 `lib/views/board/` 四个模块：`SwarmBoardFeed` 采用真实 `useVirtualizer`（零 `scrollIntoView()`、带 jsdom `observeElementRect` 零高度安全回退）+ `useDeferredValue` + `BoardPostRow` memo；`SwarmMembersPane` 使用 `O(N+M)` 最新发言映射；`SwarmOverviewPane` 使用 `useMemo` 概览派生与本地化状态标签。
- [x] 验证 150 条消息真实虚拟化窗口裁剪、#seq 跳转与 Follow 清除高亮、大小写混合成员筛选与偏好持久化，且 `pnpm run check` 全项通过。
