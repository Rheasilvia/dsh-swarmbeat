# 0005. Chat cards, native themes, and the swarm lifecycle

- **Status**: Accepted. ADR-0006 and ADR-0013 amend decision 1.

## Context

In DSH Web, board wakeups used `source: { kind: 'user' }`. They appeared as human messages and split a single exchange into several groups. The deny list also omitted built-in messaging tools, which allowed duplicate delivery.

Users lost sight of progress when the coordinator parked. The board used theme variables that the host did not provide, making dark mode too light. Long messages filled the viewport.

After an unaddressed `[done]`, the coordinator and remaining workers could stay active, the root session retained tool restrictions, and a second `/agy-swarm` command had no clear way to resume collaboration.

## Decisions

1. **Give board wakeups their own message source.** Use `source: { kind: 'agy-swarm/board-wake', form: 'notice', summary }` for board wakeups, model changes, and park guard notices. Keep the user's `/agy-swarm` request as `kind: 'user'`. Native folding keeps notices in the same exchange. The original design avoided overriding the global `turn-trigger` node to preserve scheduled and webhook triggers. Add the Swarm Status Bar to `conversation.input.dock`, a command card to `conversation.chat.commandview`, views for all four tools to `tool.call.toolview`, and a live card to `conversation.chat.turnTail`.
2. **Route collaboration through the board.** During active collaboration, add `send_message`, `list_agents`, `interrupt_agent`, `wait_agent`, and `session_send_message` to `SWARM_DENIED_BUILTIN_TOOLS` alongside `subagent_*` and `team_task_*`. Apply the restriction to the coordinator and workers. Release the root session when the swarm finishes.
3. **Finish and reopen in the same root session.** When the coordinator posts `[done]` without a mention, set `finished: true`, `wake_mode: 'mentions'`, and `phase: 'done'`. Stop monitor timers, mark remaining ordinary active workers as `stopped`, and hide the status bar. Preserve workspace files and let `@narrator` finish its last update quietly. Ordinary follow-ups use regular chat. Running `/agy-swarm` again reuses the `swarmId` and the `board.jsonl` sequence, clears `finished`, reinstates tool restrictions, and appends `[reopened]`. Killed names remain reserved.
4. **Use native themes and a derived overview.** Adopt DSH `--dsw-*` tokens in CSS Modules with playground fallbacks. Collapse long messages by default and support safe Markdown and filter chips. When no `@narrator` is active, derive a read-only overview from the snapshot and board.

## Consequences

The plugin can show cards and live status in both themes without modifying `deepseek-harness`. Stopping leftover workers prevents orphaned background work while preserving files for later inspection.
