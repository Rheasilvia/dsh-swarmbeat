# Swarm 主窗口感知、卡片化呈现、原生主题融合与完成态生命周期

- **Status**: accepted (Decision 1 amended by ADR-0006 and ADR-0013)

## Context

在 DeepSeek Harness（DSH）Web UI 中真实运行多 Agent 协作任务后，暴露了四类系统级问题：

1. 唤醒投递使用了 `source: { kind: 'user' }`，导致 DSH 将系统消息板唤醒渲染为人类用户输入气泡并强行拆开多个对话分组（`exchange`）；同时 `SWARM_DENIED_BUILTIN_TOOLS` 漏禁了 DSH 实际的内置沟通工具（`send_message` / `list_agents` / `interrupt_agent` / `wait_agent` / `session_send_message`），引发双重投递。
2. 协调者进入挂起等待后主聊天窗口缺少实时运行感知；看板 CSS 使用了非宿主变量名导致深色模式发白且长消息铺满视野。
3. 发布无提及 `[done]` 后协调者与残留工作者未明确退出活跃状态、根会话工具限制未解除，且同会话再次执行 `/agy-swarm` 时缺少清晰的衔接路径。

## Decisions

1. **自定义 `MessageSource` 与非侵入式槽位矩阵**：
   - 将所有消息板唤醒、模型切换与挂起守卫提示改为 `source: { kind: 'agy-swarm/board-wake', form: 'notice', summary }`（仅保留用户输入的 `/agy-swarm` 为 `kind: 'user'`），利用 DSH 原生触发折叠与同组归并能力；不注册全局 `conversation.chat.node`（`turn-trigger`）以避免覆盖宿主定时任务与 Webhook 触发条。
   - 在客户端通过 `conversation.input.dock` 提供活跃期实时状态栏（Swarm Status Bar），并补充 `conversation.chat.commandview`（`agy-swarm`）、`tool.call.toolview`（4 个 Swarm 工具）及 `conversation.chat.turnTail` 动态卡。
2. **双向内置通信工具拦截**：
   - 在活跃 Swarm 期间对协调者与全部工作者统一禁用 `send_message`、`list_agents`、`interrupt_agent`、`wait_agent`、`session_send_message`（与既有的 `subagent_*`、`team_task_*` 并列），强制协作通过消息板闭环；协作进入完成态后解除对协调者根会话的限制。
3. **`finished` 退出与同会话 `reopen` 生命周期**：
   - 协调者发布无 `@` 提及的 `[done]` 时，置 `finished: true`、`wake_mode: 'mentions'`、`phase: 'done'`，停掉所有监控定时器并自动将遗漏的普通活跃工作者置为 `stopped`（保留工作区文件与 `@narrator` 静默写完末帧），同时收起 Dock 实时状态栏。
   - 同一根会话在完成态下普通追问走常规对话，再次发送 `/agy-swarm` 时执行 `reopen`：复用同一 `swarmId` 与连续 `board.jsonl`、清除 `finished` 标记、重新启用工具限制并追加 `[reopened]` 系统分隔消息（已终止成员名称仍不可复用）。
4. **DSH 原生 `--dsw-*` 主题与派生概览兜底**：
   - 客户端 CSS Modules 全部迁移至 DSH 原生 `--dsw-*` 主题令牌并配合 Playground 降级变量；Board tab 支持长文默认折叠、轻量安全 Markdown 排版与过滤芯片；未启用 `@narrator` 时自动从快照与消息板派生只读兜底概览（Derived Overview）。

## Consequences

- `dsh-agy-swarm` 无需修改 `deepseek-harness` 宿主源码即可在浅/深色模式下呈现原生卡片与实时状态条。
- 完成态自动停用遗漏普通工作者虽避免了后台孤儿协程，但也不会强制删除其工作区，便于用户事后检视或手动引用。
