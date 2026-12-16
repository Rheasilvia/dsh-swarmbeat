# 0015. The `/beat` command and legacy session history

- **Status**: Superseded by [ADR-0023](0023-swarmit-command-and-beat-compatibility.md)
- **Date**: 2026-12-12

## Context

[ADR-0005](0005-swarm-ux-cards-theme-and-completion-lifecycle.md) describes completion and reopening, [ADR-0006](0006-swarm-graph-replay-command-pill-and-compact-wake-row.md) introduces the command pill, and [ADR-0013](0013-swarm-ux-surface-refinement-and-turn-language.md) covers the empty-goal card. Each uses the original `/agy-swarm` command. Saved user messages and command records retain their original text after the rename.

## Decision

Register only `/beat` and allow activation only from a root session. A bare command prompts for a goal. A nonempty goal is trimmed and delivered once to the coordinator as `/beat <goal>`.

Render both command names in history. Recognize only a leading command token, allowing initial whitespace and requiring whitespace or the end of the message immediately after it. Clicking a historical pill opens the original board without running the command.

Keep the `agySwarm` projection, `plugin:agy-swarm/state` records, disk layout, and read-only routes from [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md). Ordinary chat stays available after completion. Only an explicit `/beat` in the same root session reopens the board, including after a restart. Append `[reopened]` using the existing sequence.

## Consequences

Automation that invokes the old command must switch to `/beat`. Saved data needs no migration. Test regressions with [swarm-protocol](../../.agents/skills/swarm-protocol/SKILL.md) and the sanitized fixture recorded before the rename.
