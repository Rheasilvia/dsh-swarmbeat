# 0023. The `/swarmit` command and `/beat` compatibility

- **Status**: Accepted
- **Date**: 2026-12-16
- **Supersedes**: [ADR-0015](0015-beat-command-and-legacy-session-history.md)

## Context

[ADR-0015](0015-beat-command-and-legacy-session-history.md) renamed the original `/agy-swarm` command to `/beat` and kept only historical rendering for the old name. In practice, `/beat` reads like a heartbeat or timer rather than a multi-agent trigger, whereas `/swarmit` communicates swarm activation immediately (and nods to the viral xQc vibe-coding “SWARM IT!” stream meme).

Because SwarmBeat is already distributed as `dsh-swarmbeat` and existing sessions, user habits, scripts, and the Harbor evaluation suite invoke `/beat`, dropping `/beat` immediately would break upgrades. Inspecting `@deepseek-ai/dsh-commands` confirms that plugin `CommandDefinition` exposes `name`, `description`, `input`, `recordInput`, and `handler`, with no `aliases` field or `hidden` flag (aliases are reserved for first-party built-in commands).

## Decisions

1. **Dual-register `/swarmit` and deprecated `/beat`**: Register `/swarmit` as the primary **Swarm activation command** and keep `/beat` registered as a deprecated compatibility alias whose discovery description explicitly notes it is a deprecated alias for `/swarmit`. Because DSH has no hidden-alias support, both entries appear in the slash menu; attach the decorative SwarmBeat menu icon to both options, and unregister both when the command plugin disposes.
2. **Root-session activation, bare commands, and deprecation wording**: Allow activation only from a root session for either command; reject non-root invocations with an error referencing `/swarmit`. A bare `/swarmit` returns guidance pointing to `/swarmit [goal]` without enqueuing a follow-up message. A bare `/beat` returns guidance stating that `/beat` is deprecated and prompting `/swarmit [goal]` without enqueuing a follow-up message.
3. **Verbatim follow-up delivery and cross-command reopen**: For a nonempty goal, trim it and deliver one user follow-up message to the **Coordinator** prefixed with the command the user actually invoked (`/<invoked> <goal>`), keeping the message consistent with the recorded `command/run` event and existing `/beat` callers. Because swarms remain keyed by root session, `/swarmit` and `/beat` reopen each other’s finished boards (and historical `/agy-swarm` boards, including after a host restart) cleanly, appending `[reopened]` using the existing sequence.
4. **History rendering and unchanged persistence**: Render leading `/swarmit`, `/beat`, and `/agy-swarm` tokens—allowing initial whitespace and requiring whitespace or end of message immediately after the token—as interactive **Command Pills**, and register the chat `commandview` slot for all three names. Keep the `SwarmBeat` brand, `dsh-swarmbeat` package name, `agySwarm` **Session Projection**, `plugin:agy-swarm/state` records, `.swarm-data` / `$DSH_HOME/agy-swarm/` disk layout, and read-only HTTP routes from [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md) unchanged.
5. **Deprecation horizon and rollout boundary**: Set no fixed removal version for `/beat`; retain it as a deprecated compatibility alias until a future minor or major cleanup. Switch active **Coordinator** prompts, tool definitions, plugin locales, user-facing guides, Playground, dev smoke checks, and Web/Desktop integration scenarios to `/swarmit`. Leave the existing Harbor evaluation suite and historical specs/ADRs on `/beat` so they continue working through the alias without rewriting historical records.

## Considered Options

- **History-only compatibility (register only `/swarmit`, mirroring ADR-0015)**: Rejected because it breaks existing `v0.1.5` users, automation, and Harbor test runners immediately instead of providing a compatible transition.
- **Normalize `/beat <goal>` follow-ups to `/swarmit <goal>`**: Rejected because rewriting the text diverges from the literal command the user ran and the recorded `command/run` event, and forces unnecessary churn in `/beat`-based evaluation assertions.
- **Rename the plugin brand or internal identifiers**: Rejected to avoid package/storage migration and preserve compatibility with `dsh-swarmbeat` and existing boards.

## Consequences

- Existing `/beat` invocations and saved `/beat` and `/agy-swarm` histories continue working with zero data migration.
- Both `/swarmit` and `/beat` appear in the DSH slash-command menu until `/beat` is removed in a later release.
- Active protocol prompts change from `/beat` to `/swarmit`, which alters their prompt prefix bytes relative to earlier `/beat`-worded prompt caches.
