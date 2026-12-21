# 0030. Post-finish swarm isolation and external member resume guard

- **Status**: Accepted
- **Implementation**: Implemented
- **Date**: 2026-12-21
- **Amends**: [ADR-0002](0002-subagent-backing-and-peer-fork-fallback.md), [ADR-0005](0005-swarm-ux-cards-theme-and-completion-lifecycle.md), [ADR-0022](0022-native-protocol-calibration-and-dsh-host-boundaries.md)

## Context

Because SwarmBeat backs **Workers** with native DSH subagent sessions (`ctx.subagents.startActivation`), DSH retains every historical Swarm **Worker** in the root session's subagent catalog even after `[done]` closes the swarm or `kill` permanently retires a member. Live Desktop inspection of a **Finished** session exposed a split-brain failure mode when the user followed up in ordinary root chat without issuing `/swarmit`:

1. **Asymmetric teardown on `[done]`**: `finishSwarm()` released `SWARM_DENIED_BUILTIN_TOOLS` on the root session so ordinary chat could resume, yet left the **Coordinator**'s Swarm tools and protocol prompt sections mounted in the same process—unlike after a host restart, where **Finished** boards are left unmounted until `/swarmit` **Reopen**.
2. **External subagent revival bypass**: Seeing historical Swarm **Workers** listed as `[inactive]` in DSH `list_agents`, the root agent called built-in `send_message`, triggering `agent/created` (`source: 'resume'`). SwarmBeat re-attached those **Workers** back into the **Finished** swarm, stripped their built-in reply tools, allowed `onTurnStart` to flip `stopped` back to `working`, and let them post `#59` (`@coordinator [done]`) onto a closed **Board** while the **Coordinator** remained `done`.
3. **Missing kernel guards and stale projections**: `onTurnStart`, `onTurnEnd`, `handleTurnError`, `handleTurnAborted`, `acceptUserInput`, `recordAdmittedMentions`, `checkStop`, and `dispatchToolCommand` checked `member.finished` (true only for the **Coordinator**) instead of `board.finished`, leaving non-`narrator` roles able to mutate state and append to a **Finished** **Board**. Dirty `runtime.json` files persisted by affected sessions continued to display `working` or `waiting` **Workers** under `finished: true`.

## Decisions

### 1. External DSH resume guard on `agent/created` (live and post-restart)

- **Killed members (always blocked)**: Whenever `agent/created` fires externally for a session whose Swarm **Roster** record has `killed: true`—whether the swarm is active or **Finished**, resident in memory or unmounted after a host restart—reject the resume by throwing a clear guidance error. Read-only transcript inspection in DSH UI remains unaffected.
- **Finished-board members (blocked except internal narrator settle)**: Whenever `agent/created` fires externally for a member of a **Finished** board (`board.finished === true` in memory or `runtime.json` `finished: true` after restart), reject the resume with an actionable error instructing the root agent to ask the user to **Reopen** via `/swarmit` or spawn a fresh independent subagent. Permit only SwarmBeat's own in-flight **Narrator** resume (tracked by `pendingMemberAttaches` for a member with `wakeableAfterFinish: true`).
- **Unmounted post-restart resolution**: On `agent/created` for non-root sessions, `AgySwarmService` resolves the ancestor root session (preferring `ctx.subagents.rootOf(agent)`, falling back to walking `parentSession` with a cycle guard and hop cap) and performs a read-only disk lookup (`inspectPersistedSwarmMemberBySession`) against `.swarm-data/<rootSessionId>/` without mounting the board or writing disk files. Fresh ordinary subagents absent from the **Roster** proceed unaffected.

### 2. Symmetric coordinator surface teardown on `[done]`

- In `finishSwarm()`, `adapter.onSwarmFinished()` immediately calls `detachCoordinatorSurface()` to dispose all **Coordinator** Swarm tools (`swarm`, `post_message`, `read_board`, `swarm_wait`, `stage_artifact`), remove Swarm system prompt sections (`agy-swarm:protocol` / `agy-swarm:runtime`), and release `SWARM_DENIED_BUILTIN_TOOLS` restrictions—matching the unmounted post-restart state synchronously with no turn-end deferral.
- Re-opening via `/swarmit` (or `/beat`) runs `ensureCoordinator()`, cleanly re-registering the Swarm tools (preserving unlocked board tools), prompt sections, and built-in subagent restrictions.

### 3. Kernel `board.finished === true` defense-in-depth (`wakeableAfterFinish` exception)

- Keep **Narrator**'s existing `wakeableAfterFinish: true` settlement window ([role-policy.ts](../../src/shared/role-policy.ts)) so it can finish its final `read_board` / `view.json` / `swarm_wait` pass after `[done]`.
- For all non-`wakeableAfterFinish` roles while `board.finished === true`: `onTurnStart`, `onTurnEnd`, `handleTurnError`, `handleTurnAborted`, `acceptUserInput`, and `recordAdmittedMentions` are strict no-ops, `checkStop` allows stopping immediately, and `dispatchToolCommand` throws an error instructing the caller to **Reopen** via `/swarmit`.
- For `wakeableAfterFinish` (**Narrator**) while `board.finished === true`: allow only read-only `read_board`, `swarm_wait`, and `swarm` (`status` | `models`), rejecting all mutating `swarm` actions.

### 4. Read-only projection normalization for dirty finished boards

- In [snapshots.ts](../../src/host/board/snapshots.ts), when `state.finished === true` and a non-`killed` member with `stoppedOnFinish: true` (**Worker** or **Monitor**) carries a persisted state other than `stopped`, project it in memory as `stopped` (clearing `paused`/`manual_pause`, setting `wake_mode: 'mentions'` and `wait_since: 0`) across `buildMemberView`, `buildStatusSnapshot`, `buildBoardSnapshot`, `buildProjectionSummary`, and `buildGraphSnapshot`.
- Leave `coordinator` and `narrator` untouched and never mutate `runtime.json`, `members.json`, or `board.jsonl` on disk.

## Consequences

- Ordinary root-chat follow-ups after `[done]` behave identically whether the host stayed alive or restarted: the root agent has no leaked Swarm tools or protocol prompts, and cannot silently hijack historical Swarm **Workers** or **Killed** members via built-in subagent tools.
- Even if an unexpected caller invokes orchestrator hooks or tools directly on a **Finished** board, state and **Board** logs stay frozen except for **Narrator**'s bounded read-only overview settle.
- Previously polluted `finished: true` sessions render clean `stopped` worker states and `0` working counts without destructive migrations.
