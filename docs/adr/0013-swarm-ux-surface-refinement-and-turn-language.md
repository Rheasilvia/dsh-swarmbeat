# 0013. Swarm 交互表面收敛、协同轮次状态语言与输入引导

- **Status**: accepted
- **Amends**: [ADR-0005](file:///Users/chenmengjie/Documents/Workspace/rea-agy/dsh-agy-swarm/docs/adr/0005-swarm-ux-cards-theme-and-completion-lifecycle.md) Decision 1
- **Supersedes**: [ADR-0007](file:///Users/chenmengjie/Documents/Workspace/rea-agy/dsh-agy-swarm/docs/adr/0007-multi-worker-run-panel-wake-coalescing-and-board-drilldown.md) Decision 1

## Context

在 DSH Web 端连续验证 ADR-0005 与 ADR-0007 后，多表面协同呈现仍存在四类交互噪声与语义断层：

1. **对话流重复与未成型闪烁**：提交 `/agy-swarm <goal>` 时，宿主先同步写入 `command/run` 与 `0 workers / Head #0` 首帧快照再追加用户消息，导致 `Swarm Launch` 与 `Swarm Board`（`SwarmRunPanel`）倒挂在用户消息上方，且活跃期与底部 `SwarmStatusBar` 功能高度重叠；同时协调者回复末尾输出了不可点击的 `agy-swarm board --swarm ...` 裸命令行文本。
2. **右侧面板与计数口径过重**：DSH 右侧会话面板已绘制 `Swarm` 标题栏与计数，内部 `SwarmSessionSection` 仍嵌套二级卡片、裸 `session-*` UUID、四格大指标和大蓝按钮；计数将协调者本人计入（`1/1`），与顶部活动岛屿口径不一致。
3. **主对话单轮完成态语义误导**：协调者把任务派发给工作者后挂起等待，DSH 原生 `turn-process` 折叠条仍显示 `Completed in Xs`（已完成），且原生 `Deep diving` 指示条消失，造成“整件事已经结束”的错觉。
4. **活跃期输入引导缺失**：Swarm 运行期间根会话输入框虽然能即时向协调者投递消息，但缺乏针对协调者与工作者当前状态的占位提示。

## Decisions

1. **收敛对话流卡片并清理 DSH 宿主 `open_board` 裸文本**：
   - 彻底移除对话流中的 `SwarmRunPanel`（`agy-swarm-run`）与 `runPanelOverride` 持久化字段，不再在底部 Dock 或右侧单行额外堆叠 `Graph` 按钮，统一由单一 `Board` 快捷入口进入右侧多标签页切换 `Board / Graph / Overview / Members`。
   - `SwarmCommandCard` 在带目标且正常执行/完成时静默不渲染（下方用户消息已携带 `/agy-swarm` **命令药丸**），仅在命令失败或无参数裸启 `/agy-swarm` 时展示。
   - DSH 宿主 `AgySwarmService` 初始化编排器时将 `openBoardCommand` 置空（`''`），沿用 `coordinator.json` 中“`open_board` 为空时不输出链接或命令”的契约消除不可点击的裸 CLI 文本；独立 CLI/库编排器仍保留默认命令字符串。

2. **分阶段显现契约与默认折叠右侧面板**：
   - **0 工作者规划期保持静默**：`workers.length === 0 && head === 0` 时，底部 `SwarmStatusBar`、右侧 `SwarmSessionSection` 与右侧标题计数均不显现。
   - **底部 `SwarmStatusBar`**：仅在 `!finished && liveWorkers > 0` 时显示（包含 `reopen` 后尚未拉起新工作者期间也保持隐藏），未命名时使用友好标题兜底而非裸 `swarmId`。
   - **右侧 `SwarmSessionSection` 与标题计数**：在 `workers.length > 0 || head > 0` 后显现，进入**完成态（Finished）**后继续保留为折叠态单行摘要便于回看历史看板；默认折叠（不跨刷新持久化，切会话或刷新回归折叠），按需展开为可点击的工作者列表（直达只读子会话）与纯工作者口径统计底栏；右侧标题计数与所有统计均排除协调者，完成态展示 `#Head`。

3. **Swarm 协同轮次状态语言与后台呼吸态**：
   - 新增无视图状态节点定义 `agy-swarm-turn-state`，将每个 `Turn` 内的 `plugin:agy-swarm/state` 快照通过 DSH `ChatNodeStore.turnDataSource` 索引到所属轮次（`visibility: 'hidden'`，不污染可见对话流与过程折叠判定）。
   - 以 `priority: -10` 覆盖 `conversation.chat.node`（`key: 'turn-process'`）：在 Swarm 未完成且已创建工作者的中间协调轮次显示 **`已协调，用时 Xs`**（EN: **`Coordinated in Xs`**），折叠展开过程细节交互与原生完全一致；在最终 `[done]` 完成轮、失败/中断轮以及普通非 Swarm 轮次保留原生 `已完成，用时 Xs` / `Completed in Xs`。
   - 注册 `conversation.chat.turnTail`（`id: 'agy-swarm-waiting'`）：仅在最新一轮已闭合且协调者挂起等待、仍有工作者在后台执行时，在回复末尾呈现贴近 DSH `Deep diving` 风格的轻量呼吸提示（`工作者执行中：@worker …`）；协调者重新唤醒或进入完成态时自动消失。

4. **保持活跃期用户输入与双态 Placeholder 引导**：
   - 根会话输入框在 Swarm 运行期间全程保持可用，确保人类可随时向协调者纠偏、答疑、切换模型或转达概览反馈。
   - 通过 DSH `conversation.input.placeholder` chain 插槽按活跃状态动态挂载：在存在存活工作者且未完成期间区分“工作者运行中，输入消息将发送给协调者…”与“输入消息将在下一节点发送给协调者…”双态文案，进入完成态后立即注销恢复 DSH 原生默认占位提示。

## Consequences

- 根对话流回归干净的“命令药丸 → 协调者回复/工具调用 → 轻量唤醒微刻度 → 协同轮次状态”叙事，消除了刚提交即闪烁两张大卡与裸 CLI 命令行的问题。
- 右侧会话面板与顶部活动岛屿在所有视图下均保持纯工作者口径一致，避免协调者占数与默认占用过多侧栏高度。
