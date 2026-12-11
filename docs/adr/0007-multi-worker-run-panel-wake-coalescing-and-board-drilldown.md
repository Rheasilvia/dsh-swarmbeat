# 0007. 多 Worker 协作运行面板、协调者唤醒合批与指挥室下钻

- Status: accepted (Decision 1 superseded by ADR-0013)
- Date: 2026-12-10
- Deciders: `dsh-agy-swarm` maintainers

## Context

在 4–5 名并发工作者、十几轮协作交互场景（如“坦克大战游戏开发”）下，仅优化单条消息或卡片边距仍存在三类结构性体验问题：

1. **主对话被拆散为高频事件流水账**：工作者常规 `[checkpoint]` 与密集到达的 `@coordinator` 都会在根会话触发独立执行轮次，导致多个孤立的 `Completed in Xs` 与唤醒条穿插破坏叙事节奏。
2. **缺少全生命周期的主对话聚合锚点**：原有 `SwarmTurnTailCard` 仅按当前轮次挂载且无法跨回合折叠整场协作，也未在完成后自动收敛；而根会话实际上已经持久化了完整的 `plugin:agy-swarm/state` 状态事件序列。
3. **右侧 Swarm Board 多线程下钻不够直接**：在 20+ 条消息下，缺少一键聚焦关键里程碑、`Graph` 选中成员后直接下钻到 `Board` 筛选，以及 `Overview` 工作流按工作者直达子对话的联动通道。

## Decisions

1. **以持久化 `ConversationNodeDefinition` 替代 `turnTail` 尾部卡片**：
   - 新增 `swarmRunConversationDefinition`（`kind: 'agy-swarm-run'`，目标 `chat`，归属 `groupTree: 'turn'`），直接匹配会话事件日志中的 `plugin:agy-swarm/state` 快照记录，所有事件均返回 `{ id: swarmId, role: 'start' }` 以兼容首帧、增量更新与历史分页前插，并用 `SwarmRunPanel` 替代原有的 `conversation.chat.turnTail` 注册。
   - **状态驱动自动展开/收起**：仿照 DSH `ui-workflow-run` 纪律，协调运行中或存在 `paused` 需关注成员时默认展开成员进度清单（可直达对应工作者只读子对话）；进入完成态（`finished: true`）后自动收敛为单行摘要条，并附带 `Graph` / `Board` 快捷入口（通过模块级标签请求分发复用单一右侧栏标签页，避免生成重复标签）。
   - _Revisit boundary_：若未来 DSH 为插件在主对话提供多实例独立分组折叠 API，可扩展支持同一根会话多轮 reopen 分组展示。

2. **协议源头降噪：协调者唤醒合批 + 静默检查点约束**：
   - 在 `WakeEngine` 中引入面向 `coordinator` 的前导聚合窗口 `coordinatorCoalesceMs`（引擎核心默认 `0ms` 保持纯单测同步确定性；DSH 宿主注入 `1200ms`），密集到达的多条 `@coordinator` 合并为单次全未读投递并在 `close()`、进入 `finished` 或显式 `wake()`/`park()` 时清理挂起定时器；普通工作者保持 `0ms` 即时唤醒。
   - 在协议提示词（`worker.json` / `coordinator.json`）明确 **静默检查点** 纪律：常规进展 `[checkpoint]` 直接发板而不 `@coordinator`，仅在需协调者集成/解锁或提交最终 `[done]`（且无下游同伴）时才提及 `@coordinator`。

3. **时间轴微刻度唤醒条与指挥室联动**：
   - 将主对话内的 `agy-swarm/board-wake` 唤醒条弱化为极轻的时间轴微刻度（hover/focus 时显露 `Board` 入口），并在多条合批唤醒时展示 `N updates · @a, @b (#seq1–#seq2)` 聚合摘要。
   - 右侧看板在 `Board` 新增 `Milestones` 一键筛选、在 `Graph` 预览栏新增 `Filter @member` 下钻联动、并在 `Overview` 工作流中开放直达工作者子对话与最新 `#seq` 消息的快捷入口。

## Consequences

- 新会话从源头大幅减少主对话碎片回合，并在新旧会话中均无需修改 `deepseek-harness` 即可呈现聚合的 `SwarmRunPanel` 状态卡。
- 引入前导定时器后，`WakeEngine` 的生命周期测试需覆盖定时器取消与完成态竞态边界。
