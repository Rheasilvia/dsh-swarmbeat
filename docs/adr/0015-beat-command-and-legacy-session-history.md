# 0015. SwarmBeat 激活命令与历史会话

- **Status**: accepted
- **Date**: 2026-12-12

## 背景

[ADR-0005](0005-swarm-ux-cards-theme-and-completion-lifecycle.md) 的完成和重开流程、[ADR-0006](0006-swarm-graph-replay-command-pill-and-compact-wake-row.md) 的命令药丸与 [ADR-0013](0013-swarm-ux-surface-refinement-and-turn-language.md) 的空目标卡片均以当时的 `/agy-swarm` 为例。SwarmBeat 更换激活命令后，已保存的用户消息与命令记录仍使用原文。

## 决策

- 宿主只注册 `/beat`，只允许根会话激活。空目标沿用裸启动行为，显示目标提示。非空目标去除首尾空白后向协调者投递一次 `/beat <goal>`。
- 客户端为新旧命令记录提供展示插槽。只识别消息开头、允许前导空白且后接空白或结尾的完整命令。药丸保留原文，点击时按投影打开原消息板。显示历史命令不执行激活。
- 保留 [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md) 的 `agySwarm` 投影、`plugin:agy-swarm/state` 记录、磁盘目录和只读路由。完成态普通对话继续可用。在同一根会话中，无论是否重启，显式执行 `/beat` 才重开已完成的消息板，沿用原序号追加 `[reopened]`。

## 影响

旧自动化需要将命令改为 `/beat`。保存的数据无需迁移。回归时使用 [swarm-protocol](../../.agents/skills/swarm-protocol/SKILL.md) 和改名前生成的脱敏夹具。
