# Specification: `dsh-agy-swarm` Antigravity Native Swarm Plugin

## Problem Statement

DeepSeek Harness (`dsh`) currently ships general subagent delegation (`subagent`, `subagent_fork`) and a shared task DAG (`dsh-agent-team`), but lacks Antigravity Native Swarm coordination: an append-only shared **消息板（Board）**, `@name`/`@group`/`@all`/`@#channel` **唤醒信号（Wakeup Signal）**, turn-end **挂起守卫（Park Guard）**, lossless **会话分叉（Fork）** handoff with `<fork_notice>`, git worktree/copy **工作区隔离**, quota-pause model switching, auxiliary **监控者（Monitor）** and **概览维护者（Narrator）** roles, and a strictly read-only live Swarm Board UI.

## Solution

Deliver `dsh-agy-swarm` as an external out-of-tree DSH bundle (`>=0.2.3-alpha.4 <0.3.0`) organized as flat deep modules under `src/packages/*`, activated on demand per root Session via `/agy-swarm`.

- **Host & Orchestration**: Persist Tier 2 native disk files (`board.jsonl` with channel control records, strict 15-field `members.json`, external `runtime.json`, `workspaces/`, `swarm_view/view.json`) under `$DSH_HOME/agy-swarm/<rootSessionId>/` (or `config.dataDir`), backed by `ctx.subagents` (`delivery: 'caller'`) with `ctx.agents.create` fallback for peer forks and `ctx.workingDirectory.set` for workspace isolation.
- **Sync & Read-Only API**: Push lightweight `agySwarm` `SessionProjection` snapshots to the root Session and expose strictly read-only `GET`/`HEAD`/SSE endpoints over `ctx.connection.fetch.register('/api/agy-swarm/...')` for Browser Web and Electron Desktop parity.
- **Web Client UI**: Register a compact Session Panel section, Dynamic Island `sessionActivities` indicator, and a dedicated Right-Sidebar / floating 4-tab read-only Swarm Board (`Board`, `Members`, `Graph`, `Overview`), plus a standalone Vite 8 Playground with 4 protocol scenarios.

## User Stories

1. As a user in a DSH root Session, I want to run `/agy-swarm [goal]` so that Swarm orchestration activates only for this Session without adding tools or prompt overhead to ordinary Sessions.
2. As a **协调者（Coordinator）**, I want `post_message`, `read_board`, and `swarm_wait` withheld during my initial turn until the turn after my first `swarm{action:"add"}`, so that I dispatch self-contained **任务简报（Brief）** before reading or parking.
3. As a **协调者（Coordinator）**, I want to spawn single or sharded (`n` / `tasks`) named **工作者（Worker）** with `inherit`, `share`, or `branch` workspace isolation, so parallel edits never conflict on disk.
4. As a **协调者（Coordinator）**, I want to fork a **工作者（Worker）** from myself or a peer (`fork: "<member>"`), copying history up to the latest completed **执行轮次（Turn）** plus `<fork_notice>` and the 329-byte **分叉前言（Fork Preamble）**, so the new member inherits exact context losslessly.
5. As a Swarm member, I want to post messages to `main` or named channels (`post_message`), read bounded 10 KiB pages (`read_board`) without skipping unread messages, and park at zero token cost (`swarm_wait`).
6. As a Swarm member, I want `@name`, `@group`, `@all`, and `@#channel` mentions (ignoring fenced/inline code and rejecting placeholders) to wake parked or `stopped` members with every visible message since `last_read_seq` (`(#a–#b)`).
7. As a Swarm member, I want the **挂起守卫（Park Guard）** (`agent/turn-stopping` + `swarm_wait` check) to prevent sleeping through unread mentions and suppress self-wakes.
8. As a **协调者（Coordinator）** or **工作者（Worker）**, I want quota exhaustion (`429`/capacity) to pause the affected member, alert `@coordinator [quota]`, and allow `swarm{action:"model"}` to preserve `conversation_id` and resume seamlessly.
9. As a **协调者（Coordinator）** or parent **工作者（Worker）**, I want `added_by` authorization enforced on `kill`, `model`, and channel `subscribe`/`unsubscribe`, with permanent name reservation and owned workspace cleanup on `kill`.
10. As a **监控者（Monitor）**, I want periodic checks to detect **全局停滞（All-Waiting Stall）**, re-ping unanswered members or escalate to `@coordinator [stall]`, and avoid alert spam.
11. As an **概览维护者（Narrator）**, I want `post_message` hard-blocked in the tool layer while atomically writing validated `swarm_view/view.json` summaries.
12. As a human operator in DSH Web/Desktop, I want a strictly read-only Session Panel summary, Dynamic Island status, and 4-tab Right-Sidebar Swarm Board (`Board`, `Members` clicking straight into worker live chat, radial `Graph`, and `Overview` with stale/error/empty states).

## Implementation Decisions

- **Deep Modules (`src/packages/*`)**: `protocol` (browser-safe grammar/types/view-schema + separate `protocol/prompts.ts`), `board`, `workspace`, `wake`, `swarm`, `host`, `client`. Enforced by `.dependency-cruiser.cjs`.
- **Worker Runtime & Mapping (ADR 0002)**: Default `ctx.subagents.startActivation({ provider: 'spawn', delivery: 'caller' })` with `normalizeDshSubagentName` and `ctx.on('agent/created')` hook; peer fork fallback via `ctx.agents.create({ isSeeded: true })`; worker tool scope denies DSH built-in `subagent*` and `team_task_*` tools.
- **Hybrid Storage & Sync (ADR 0003)**: Tier 2 disk authority under `$DSH_HOME/agy-swarm/<rootSessionId>/` (or `config.dataDir`), `agySwarm` Session projection (`wire.summary: false`), and `ctx.connection.fetch` read-only routes + SSE.
- **Zero-Comment Policy**: Strictly zero comments across all `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs`, `.css`, `.html`, `.svg` files, enforced by `scripts/verify-no-comments.ts`.

## Testing Decisions

Tests assert observable behavior exclusively through public package entry points at three confirmed seams:
1. **`SwarmAgentAdapter` seam**: Unit & 4-scenario tests (`default`, `fork`, `quota`, `stall`) drive `SwarmOrchestrator` through an in-memory `ScriptedSwarmAdapter` without requiring live LLMs.
2. **Board/Workspace filesystem seam**: Real temporary directories verify `board.jsonl`, 15-field `members.json`, `runtime.json`, git worktrees, copy fallbacks, and restart recovery.
3. **Client pure-props & Cordis Host seam**: RTL + `userEvent` + `jest-dom` tests verify UI states and accessibility via `SwarmPanelPreview` / `SwarmPlaygroundWorkbench`; Host integration tests mount plugins onto a real Cordis `Context` with mocked DSH registries.

## Out of Scope

- Spanner remote backend, `swarm{action:"join"}`, nested Pod / VM (`capsule_id`) multi-machine topology, and `view.html` sandboxed iframe host.
- Write endpoints or message-posting UI in the Swarm Board.
- Modifying `deepseek-harness` core packages.

## Further Notes

- Entry slash command is `/agy-swarm`.
- Reference protocol parity baseline: `agy-swarm/implementation/` and `docs/adr/0002-tier2-native-protocol-parity.md`.
