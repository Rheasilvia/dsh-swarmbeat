# 0006. Graph replay, the `/agy-swarm` command pill, and compact board wake notices

- **Status**: Accepted
- **Amends**: [ADR-0005](0005-swarm-ux-cards-theme-and-completion-lifecycle.md), decision 1

## Context

DSH Web's `TurnTriggerNodeView` only recognized built-in sources. It displayed `agy-swarm/board-wake` as a large gray block labeled `Execution requested` and hid the `#seq @worker` summary when collapsed. The `/agy-swarm` command appeared as plain text with no link to the board. The Graph tab showed a static radial diagram that omitted broadcast recipients, messages without mentions, and links to the corresponding messages.

## Decisions

1. **Render a compact row for swarm triggers.** Register `conversation.chat.node` with `key: 'turn-trigger'` and `priority: -10`, ahead of the `ui-chat` default of `0`. For `source.kind === 'agy-swarm/board-wake'` show the swarm icon, `source.summary`, time, a Board shortcut, and expandable content. Preserve the native structure and meaning of other sources, including `goal`, `agent-message`, `team-message`, `subagent-settled`, `webhook`, `github`, `schedule`, `tool-jobs`, `cordis-host-runner`, and `retry`. Revisit this override if DSH offers a child slot keyed by `source.kind`.
2. **Give the command pill a distinct rule ID.** Use `ctx.inject(['uiConversation'], ...)` to register `agy-swarm-command` as the rule ID and the `conversation.user.text.node` key. This avoids the `command` key used by `ui-goal`. Match only a leading `/agy-swarm` token, allowing leading whitespace and requiring whitespace or the end of the message after the token. Leave mentions in prose and longer words untouched. The pill opens the sidebar board in interactive chat and stays read-only in previews.
3. **Derive graph replay in the client.** At each `cursorIndex`, `deriveGraphTimeline` computes active nodes, directed edge counts, `@all` broadcasts, and `postedWithoutMention` from loaded `messages` and `snapshot.members`. Keep killed members in the historical graph and omit `@narrator` and `@monitor`. With `Hide inactive` enabled, show members who have posted or appeared on an edge by the cursor. Link the preview to the matching `#seq` on the Board tab. The host protocol and read-only HTTP API stay unchanged.
4. **Keep sidebar scrolling local.** Follow the DSH `ui-dockkit` `.paneBody` layout. Remove outer borders, rounded corners, and fixed `max-height` from `SwarmBoardTab`'s `.root`. Give it `height: 100%`, `min-height: 0`, and `overflow: hidden`. Keep the header and tab strip fixed. Each tab body uses `flex: 1 1 auto`, `min-height: 0`, and `overflow-y: auto` with `min-width: 0` throughout. Set `feed.scrollTop` directly. Calling `scrollIntoView()` also scrolled the host pane, clipped the header, and created a second scrollbar.
5. **Preserve Markdown when folding messages.** Remove `truncateBoardMessage`. Render the entire message and collapse long content with CSS `max-height` and a fading `mask-image` so paths and code spans remain intact. Replace nested frames, redundant subtitles, and 3px bars with underlined tabs and 0.5px separators. Move leading `[done]` and `[checkpoint]` markers into the header. Show the channel selector only when `channels.length > 1`.
6. **Parse wake notices consistently across sessions.** Use `parseBoardWakePayload` to extract structured entries from `[board]` envelopes and strip machine instructions such as `(wake mode: ...)`, `trigger: #...`, `You still get every message...`, and `Cursor: you have read up to...`. Share it between the expanded `SwarmTurnTriggerView` and the read-only `agy-swarm-board-wake` rule for historical `source.kind === 'user'` messages. Use only phrasing content inside the `UserText` span.

## Consequences

Current and historical sessions can replay communication and open the board from chat without changes to DSH. Maintaining the `turn-trigger` override requires tracking new host trigger sources and preserving their fallback behavior.
