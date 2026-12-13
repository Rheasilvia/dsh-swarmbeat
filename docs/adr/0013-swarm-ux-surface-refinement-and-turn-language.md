# 0013. Swarm views, coordination status, and composer guidance

- **Status**: Accepted
- **Amends**: [ADR-0005](0005-swarm-ux-cards-theme-and-completion-lifecycle.md), decision 1
- **Supersedes**: [ADR-0007](0007-multi-worker-run-panel-wake-coalescing-and-board-drilldown.md), decision 1

## Context

Testing ADR-0005 and ADR-0007 in DSH Web revealed four problems.

1. When the user submitted `/agy-swarm <goal>`, DSH wrote `command/run` and an initial `0 workers / Head #0` snapshot before appending the user message. The Swarm Launch and Swarm Board cards flashed above the request. `SwarmRunPanel` duplicated the active `SwarmStatusBar`. Coordinator replies also ended with a plain `agy-swarm board --swarm ...` command that users could not click.
2. The session sidebar already displayed a Swarm heading and count. `SwarmSessionSection` added nested cards, a raw `session-*` UUID, four large metrics, and a prominent button. Counting the coordinator as a worker produced `1/1` while the activity indicator showed a different number.
3. When the coordinator assigned work and parked, the native `turn-process` label read `Completed in Xs` and the `Deep diving` indicator disappeared. Users could mistake the end of a turn for the end of the task.
4. The root composer could reach the coordinator during a run, but its placeholder gave no indication of when the coordinator would see the message.

## Decisions

### 1. Remove duplicate cards and command text

Remove `SwarmRunPanel` (`agy-swarm-run`) from the conversation and drop the persisted `runPanelOverride` field. Use one Board shortcut to reach the Board, Graph, Overview, and Members tabs. Remove extra Graph buttons from the dock and sidebar summary.

Show `SwarmCommandCard` only for a failed command or a bare `/agy-swarm`. The command pill in the user message already identifies a normal launch with a goal.

In DSH, `AgySwarmService` passes an empty `openBoardCommand` to the orchestrator. The `coordinator.json` rule for an empty `open_board` suppresses both links and command text. Standalone CLI and library consumers retain the default command string.

### 2. Reveal progress as work begins

- While `workers.length === 0 && head === 0`, hide the status bar, sidebar section, and heading count.
- Show `SwarmStatusBar` only when `!finished && liveWorkers > 0`. After reopening, keep it hidden until workers resume. Use a readable fallback title for unnamed swarms.
- Show `SwarmSessionSection` and its count once `workers.length > 0 || head > 0`. Keep a collapsed one-line summary after completion so users can revisit the board. Reset expansion on refresh or session change. Expanding shows links to read-only worker conversations and a statistics footer. Exclude the coordinator from every worker count, and show `#Head` after completion.

### 3. Distinguish coordination from completion

Index each turn's `plugin:agy-swarm/state` snapshots with a hidden `agy-swarm-turn-state` node through `ChatNodeStore.turnDataSource`. Its `visibility: 'hidden'` keeps it out of the conversation and process-folding logic.

Override `conversation.chat.node` for `key: 'turn-process'` at `priority: -10`. Show `Coordinated in Xs` for intermediate coordinator turns once workers exist and the swarm is active. Preserve native expansion and the host's status labels for final `[done]`, failed, interrupted, and ordinary turns.

Register `conversation.chat.turnTail` with `id: 'agy-swarm-waiting'`. Show a subtle animated list of running workers only when the latest turn has ended, the coordinator is parked, and workers are still running. Hide it on coordinator wakeup or swarm completion.

### 4. Keep the composer available

Keep root input available for corrections, questions, model changes, and overview feedback. Use the `conversation.input.placeholder` chain while workers are live and the swarm is active. Distinguish a message that steers running workers through the coordinator from one that the coordinator will receive at the next step. Restore the host placeholder on completion.

## Consequences

Chat shows the command pill, coordinator replies and tools, compact wake notices, and turn status without duplicate launch cards. The session sidebar and activity indicator count the same workers and leave more room for other sessions.
