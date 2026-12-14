# 0007. Multi-worker progress, coordinator wake coalescing, and board navigation

- Status: Accepted. ADR-0013 supersedes decision 1.
- Date: 2026-12-10
- Deciders: `dsh-agy-swarm` maintainers

## Context

Runs with four or five concurrent workers and a dozen exchanges, such as a tank game project, exposed three problems.

1. Routine `[checkpoint]` posts and bursts of `@coordinator` mentions each started a separate root turn. Repeated `Completed in Xs` labels and wake notices interrupted the conversation.
2. `SwarmTurnTailCard` covered one turn at a time and could neither collapse a whole run nor summarize it on completion. The root session already stored the full sequence of `plugin:agy-swarm/state` snapshots.
3. With more than 20 messages, users needed shortcuts to milestones, a Board filter for a selected Graph member, and direct access to worker conversations from Overview.

## Decisions

1. **Replace the turn-tail card with a persistent conversation node.** Register `swarmRunConversationDefinition` as a `ConversationNodeDefinition` with `kind: 'agy-swarm-run'`, target `chat`, and `groupTree: 'turn'`. Match each `plugin:agy-swarm/state` record and return `{ id: swarmId, role: 'start' }` for every event so initial loads, updates, and older pages group consistently. Replace `conversation.chat.turnTail` with `SwarmRunPanel`.
   - Follow `ui-workflow-run` by expanding progress while work continues or a `paused` member needs attention. Link each worker to its read-only conversation. On `finished: true`, collapse to one line with Graph and Board shortcuts that share a single sidebar tab through the module's tab request dispatcher.
   - Revisit grouping by reopen cycle if DSH supports independent collapsible plugin groups in the main conversation.
2. **Coalesce coordinator wakeups and use silent checkpoints.** In `WakeEngine`, start a window on the first mention. Set `coordinatorCoalesceMs` to `0ms` by default for deterministic engine tests and `1200ms` in DSH. Deliver all unread messages together. Cancel timers on `close()`, `finished`, explicit `wake()`, or `park()`. Workers still wake immediately.
   - In `worker.json` and `coordinator.json`, post routine `[checkpoint]` updates without `@coordinator`. Mention the coordinator for integration, unblocking, or final `[done]` when no downstream peer is waiting.
3. **Connect the conversation and sidebar.** Show `agy-swarm/board-wake` as a small timeline marker. Reveal the Board link on hover or focus. Summarize batches as `N updates · @a, @b (#seq1–#seq2)`. Add a `Milestones` filter to Board and a `Filter @member` action to Graph. Link Overview to worker conversations and their latest `#seq`.

## Consequences

New sessions produce fewer fragmented turns. Both new and historical sessions can show aggregated progress without changes to `deepseek-harness`. Lifecycle tests must cover timer cancellation and races with completion.
