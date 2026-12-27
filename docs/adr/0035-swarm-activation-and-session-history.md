# 0035. Separate swarm activation, live Board state and session history

**Status: Implemented** (accepted 2026-12-27; verified across both DSH `0.3.0-rc.5` and `0.4.0-rc.1` locally on `darwin-arm64` with candidate `978fbf6`, archive SHA-256 `bdc61825b1362af1ebf76cc8fa72ef051a800b7dadb4566c7d4f0cc757a1e8f4`; see [Verified candidate evidence](../specs/dsh-0-3-0-4-compatibility.md#verified-candidate-evidence)).

SwarmBeat previously called `appendPluginRecord` in [src/host/projection.ts](../../src/host/projection.ts) to update the session panel and record past turns. DSH [reserves this writer for its own experimental packages](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/core/session-store/README.md#L137-L144). Both the live display and the historical record now operate without calling `appendPluginRecord`.

## Decision

Register `/swarmit` as the sole Swarm activation command. Preserve `/swarmit settings` as a separate settings action. Remove `/beat` from execution, the menu, programmatic activation and Reopen. Do not intercept it or forward it to another command. Users with scripts that still invoke it must switch to `/swarmit`.

Use DSH's native command events to signal a successful activation. Read the current Board through the existing authenticated connection. Keep active updates on the Multiplexed Board Stream. A Settled Swarm uses no additional live subscription. A new successful activation, opening the view or reconnecting gives the client a chance to refresh. A direct background Reopen can remain invisible until the next refresh.

Keep old plugin records readable. Record only the facts needed for new per-Turn labels in SwarmBeat storage. A missing historical fact leaves the native DSH status visible. When a historical `/beat` command can be tied unambiguously to its original Board, show a Command Pill beside that command and leave the user's text intact. A historical click opens the original Board for viewing. Preserve the existing `/agy-swarm` history path.

## Consequences

This replaces the writer in [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md), the executable alias in [ADR-0023](0023-swarmit-command-and-beat-compatibility.md) and the live Reopen trigger in [ADR-0031](0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md). The settings distinction in [ADR-0024](0024-in-chat-settings-and-volatile-profile-config.md) and the protections in [ADR-0030](0030-post-finish-swarm-isolation-and-member-resume-guard.md) continue to apply with `/swarmit` alone. The previous alias references in [ADR-0022](0022-native-protocol-calibration-and-dsh-host-boundaries.md) and [ADR-0032](0032-plan-c-reliability-tasks-and-explicit-roles.md) describe earlier behavior.

Keeping the writer would rely on an unsupported extension point. A dedicated notification stream would improve background freshness at the cost of an idle connection. Matching arbitrary text by prefix would mislabel new chat or another plugin's command. Some old messages will therefore have no shortcut even when the Board is still readable.
