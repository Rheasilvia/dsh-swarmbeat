# Root Composer Prompt Suggestions

Status: implemented

Design approved in [ADR-0028](../adr/0028-role-scoped-prompt-suggestions-and-live-swarm-stage.md). Interactive UI and state-machine prototype captured on branch `test/prototype-stage-and-suggestions` (`322beaa`).

## Problem Statement

While **Workers** execute long-running **Slices**, the **Coordinator** in the root session enters **Park** at zero token cost and stops emitting assistant messages until a qualifying **Wakeup Signal** arrives. During this quiet interval, the empty root composer displays only static status text (`"Workers are running..."` or `"Coordinator is working..."`), giving the user no actionable hint about what decision is pending, what new deliverable just landed, or how they can steer the active swarm next.

At the same time, generating predictions must neither burn background model tokens while the **Coordinator** is **Parked**, nor expose root-composer control to **Workers**, nor trap keyboard focus when a user wants to tab past an empty input box.

## Solution

Replace the static active-swarm input placeholder with a context-aware, single-line **Prompt Suggestion** rendered as ghost text with a `Tab` keycap inside the empty root composer.

The **Coordinator** supplies explicit follow-up suggestions at zero extra tool round-trips when parking or closing a round, optionally supplemented by an active **Narrator** overview. While the **Coordinator** remains **Parked**, the client refreshes stale suggestions deterministically at zero token cost whenever higher-priority **Board** blockers or newly surfaced **Stage Artifacts** arrive. Pressing `Tab` in the focused empty composer inserts the suggestion into the draft without auto-submitting (always yielding to open `/` or `@` trigger menus), while pressing `Escape` dismisses the current suggestion so normal `Tab` focus traversal resumes immediately.

## User Stories

1. As a root-session user waiting on running **Workers**, I want to see one relevant predicted follow-up question in the empty composer placeholder, so that I know how I can steer or inspect the swarm without staring at a static waiting message.
2. As a keyboard user, I want pressing `Tab` in an empty root composer to insert the **Prompt Suggestion** into my editable draft with the caret at the end rather than submitting immediately, so that I can review or tweak the wording before sending.
3. As a keyboard-only user navigating with assistive technology, I want pressing `Escape` in an empty root composer to dismiss the active **Prompt Suggestion** until the next swarm state change, so that my next `Tab` keystroke moves focus naturally to the composer toolbar without a keyboard trap.
4. As a user typing a `/` command or `@` mention in the composer, I want `Tab` to complete the open trigger menu option instead of inserting a **Prompt Suggestion**, so that native slash and mention completion is never hijacked.
5. As a pointer or touch user, I want a compact click target to fill the active **Prompt Suggestion** into the composer draft, so that I can accept a suggestion without a physical `Tab` key.
6. As a user whose **Worker** hits an unresolved blocker or decision on the **Board** while the **Coordinator** is **Parked**, I want the composer placeholder to pivot immediately to a prompt addressing that blocker, so that I can unblock the team right away.
7. As a user watching **Swarm Stage**, I want a newly surfaced **Stage Artifact** to update the **Prompt Suggestion** toward reviewing or refining that deliverable when no higher-priority blocker is open, so that visual feedback and next-step guidance feel connected.
8. As a user whose swarm just became **Finished** (`[done]`), I want the **Coordinator**'s closing follow-up **Prompt Suggestion** to remain available for one idle turn in the empty root composer until I submit a message or press `Escape`, so that transitioning from swarm completion into follow-up refinement feels seamless.
9. As a swarm operator, I want **Workers**, **Monitors**, and **Narrators** to be incapable of calling `suggest_prompt` on shared board tools, so that background members can never overwrite root-session user guidance by mistake.
10. As a cost-conscious user, I want **Prompt Suggestions** while the **Coordinator** is **Parked** to incur zero background LLM API calls, so that idle waiting preserves its strict zero-token guarantee.
11. As a screen-reader user, I want the empty composer's accessible label to announce the predicted prompt cleanly without garbled keycap punctuation, so that placeholder guidance remains WCAG 2.2 AA compliant.

## Implementation Decisions

### Role-scoped Coordinator tool parameters and overview compatibility

- Extend the per-member tool builder so `suggest_prompt` (an optional trimmed single-line string, sliced by Unicode code points to 240 characters, with empty/whitespace values ignored) is injected **only** into the **Coordinator**'s `swarm_wait` and `post_message` JSON schemas (safely inferring `'coordinator'` when `options.role` is omitted for `'coordinator'`). Omit `suggest_prompt` completely from **Worker**, **Monitor**, and **Narrator** tool definitions so non-coordinator models never see or spend schema tokens on the field.
- Enforce role authorization in the host role-policy layer (`canSuggestPrompt: true` only for `coordinator`): if any non-coordinator invocation supplies `suggest_prompt`, ignore or reject the field without mutating root projection state.
- Piggybacking `suggest_prompt` onto both `swarm_wait` and `post_message` avoids adding a dedicated tool call: `swarm_wait` stamps the suggestion with the parked `wait_since` sequence (never `board.head`) and clears stale suggestions across turns when parking without one, while `post_message` captures the closing follow-up suggestion strictly when the **Coordinator** posts an unaddressed `[done]` (ignoring `suggest_prompt` with a warning on non-closing or addressed `[done]` posts).
- Update **Coordinator** prompt guidance concisely so the **Coordinator** optionally supplies a concrete user-perspective follow-up prompt when parking or closing, while keeping static protocol prefixes invariant across turns for KV-cache reuse.
- Extend the shared `view.json` overview schema (`SwarmOverviewViewSchema`) with an optional `suggested_prompt` string field so an active **Narrator** can also supply an overview-aligned suggestion without extra tool calls.

### Projection wire contract and four-tier zero-token priority resolution

- Extend `SwarmProjectionSnapshot` (`agySwarm` **Session Projection**) with an optional structured suggestion record carrying the normalized prompt `text` and the **Board** `seq` (or monotonic update sequence) at which the **Coordinator** recorded it, plus an optional `round_start_seq` derived from the latest `[reopened]` system post (cleared alongside `promptSuggestion` before `setFinished(false)` in `reopenSwarm()`). Preserve backward compatibility with historical session projections that omit the fields (with client fallback scanning `[reopened]` messages when `round_start_seq` is absent).
- Resolve the active **Prompt Suggestion** on the client through a pure, deterministic selector using the priority order validated in the `test/prototype-stage-and-suggestions` prototype:

```ts
// Validated in prototype (test/prototype-stage-and-suggestions): four-tier priority & dismissal contract
export type PromptSuggestionOrigin =
  'blocker' | 'artifact' | 'coordinator' | 'fallback' | 'post-done'

export interface ResolvedPromptSuggestion {
  readonly text: string
  readonly origin: PromptSuggestionOrigin
  readonly seq: number
}
```

- **Priority rules**:
  1. When `snapshot.finished` is `true`: if a post-`[done]` **Coordinator** suggestion exists and has not yet been consumed by a user submission or `Escape` dismissal in that idle turn, return it (`origin: 'post-done'`); otherwise return `null` (falling back to DSH's native default placeholder).
  2. When `snapshot.finished` is `false`: compute `roundStartSeq = snapshot.round_start_seq ?? inferRoundStartFromMessages(messages)` and `effectiveFloor` (`Math.max(coordSeq, roundStartSeq)` when `roundStartSeq > 0`), skipping Round-1 `overview.suggested_prompt` / `attention` whenever `overview.as_of_seq <= roundStartSeq` and requiring `a.seq > roundStartSeq` when `roundStartSeq > 0` so Round-1 items never leak into Round 2:
     - **Tier 1 (`blocker`)**: If an unresolved high/medium `decision`, `stuck`, `error`, `failure`, or `quota` attention item, a `[blocked]` / `[error]` / `[failed]` / `[decision]` / `[stuck]` / `[stall]` / `[quota]` **Board** post occurred strictly after `effectiveFloor`, or any non-killed member (worker or coordinator) is currently quota-`paused` (even at unchanged `snapshot.head`), derive a localized prompt targeting that blocker and `@member`.
     - **Tier 2 (`artifact`)**: Otherwise, if **Board Sync Store** holds a newly arrived or updated **Stage Artifact** in the current round (`a.seq > roundStartSeq` when reopened) strictly newer than `effectiveFloor` (or updated after the **Coordinator** suggestion at equal `seq`), derive a localized prompt referencing `@worker` and the artifact title.
     - **Tier 3 (`coordinator`)**: Otherwise, use the explicit **Coordinator** (or newer current-round **Narrator** `view.json`) suggestion if present.
     - **Tier 4 (`fallback`)**: Otherwise, when live **Workers** are active, derive a concise localized prompt from the active working member roster (replacing static `"Workers are running..."` copy with an actionable steering prompt).
- **Dismissal lifecycle**: Pressing `Escape` (or submitting a message) records the active suggestion for that root session in memory; derived origins (`blocker`, `artifact`, `fallback`) match locale-independently by `(finished, origin, seq, artifactSignature)` while `coordinator` and `post-done` also compare `text`. Dismissed suggestions stay suppressed across unrelated `head` increments until a genuinely newer suggestion or state transition replaces them.

### Root composer slot rendering and keyboard arbitration

- Keep `conversation.input.placeholder` registered for root sessions whenever an active swarm has a resolved **Prompt Suggestion** or holds an unconsumed post-`[done]` suggestion. Render a clean single-line inline ghost prompt followed by a visual `Tab` badge (styled via `.swarmTokens` and shared primitives), keeping screen-reader accessible text clean and localized (`en` and `zh`).
- Centralize composer DOM event binding in the client DSH adapter layer alongside the existing `[data-composer-overlay]` observer: bind a `keydown` listener on the session composer's `[data-input-scroll]` container in the bubble phase (after Lexical's root `KEY_TAB_COMMAND` listener runs on the inner `contenteditable`, and before the browser executes native `Tab` focus traversal):
  - **Guard conditions for `Tab` acceptance**: `event.key === 'Tab'`, `!event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey`, `!event.defaultPrevented` (guaranteeing any open `/` or `@` trigger menu that consumed `Tab` in Lexical wins automatically), `!event.isComposing && event.keyCode !== 229`, active focus is inside that composer's editable root, `input.phase === 'plain'`, `input.draft === ''`, `input.attachmentIds.length === 0`, and a non-dismissed **Prompt Suggestion** is active.
  - On match: call `event.preventDefault()` and `inputActions.setDraft(suggestion.text)` (never `inputActions.submit()`), keeping focus in the composer for immediate editing or `Enter` submission.
  - **Guard conditions for `Escape` dismissal**: when the same empty-draft focus conditions hold, `!event.defaultPrevented`, no popup overlay consumed `Escape`, and a **Prompt Suggestion** is visible, call `event.preventDefault()` and mark the current suggestion dismissed so the very next `Tab` moves focus normally.
  - Observe user draft submissions (`input.phase` transitioning into `'submitting'` / `'sending'` or a new user turn) to mark any post-`[done]` suggestion consumed.
- Provide a compact clickable fill trigger in the active dock/placeholder affordance for pointer and touch users.

## Testing Decisions

- **Zero test allowlists**: All tests must import exclusively through the repository's sanctioned public module entrypoints (`@shared`, `@host`, `@host/tools`, `@client`, `@client/sync`, `@client/prefs`, `@client/ui`) with zero exceptions or allowlists in `.dependency-cruiser.cjs`.
- **Good tests verify external behavior, not private implementation details**:
  - **Shared & pure derivation contract tests** (via `@shared` and `@client/ui` / `@client/sync`, following `tests/shared/protocol.test.ts`): verify schema parsing/truncation for `suggest_prompt` and `view.json` `suggested_prompt`, four-tier priority ordering (`blocker > artifact > coordinator > fallback`), post-`[done]` single-turn retention and consumption, and sequence-scoped `Escape` dismissal reset on newer `head` events.
  - **Host tool & projection seam tests** (via `@host` / `@host/tools`, following `tests/host/host.test.ts` and `tests/host/turn-hooks.test.ts`): verify `buildSwarmToolsForMember` exposes `suggest_prompt` on `swarm_wait` and `post_message` for `coordinator` while omitting it from `worker`, `monitor`, and `narrator`; verify non-coordinator `suggest_prompt` arguments cannot mutate projection state; verify `post_message.suggest_prompt` gating to unaddressed `[done]` posts and `swarm_wait` `wait_since` stamping / stale-suggestion clearing; verify `agySwarm` **Session Projection** updates across **Park**, **Deferred Park**, `[done]`, and `/swarmit` **Reopen** (`round_start_seq` + pre-`setFinished(false)` clearing).
  - **Client slot, keyboard & accessibility seam tests** (via `@client` `apply(ctx)` and `@client/ui`, following `tests/client/swarm-turn-ux.test.tsx` and `tests/client/command-menu.test.tsx`): verify ghost placeholder rendering in `en`/`zh`, `Tab` calling `inputActions.setDraft` without `submit`, yielding when an open `/` or `@` menu calls `preventDefault()`, IME composition (`isComposing` / `keyCode: 229`) non-interference, `Escape` dismissal unblocking native `Tab` focus movement, post-`[done]` clearing after send, and `expectNoA11yViolations` (`axe-core`).

## Out of Scope

- Spawning background or sidecar LLM completions to synthesize prompt suggestions while the **Coordinator** is **Parked**.
- Multi-suggestion carousels or multi-line autocomplete dropdowns inside the composer editor.
- Auto-submitting prompts on `Tab`.
- Modifying `/swarmit settings` (`cordis.patch.yml`) with server-side toggle flags for prompt suggestions.

## Further Notes

- Fully decoupled at the wire and host layers from **Swarm Stage**: when **Swarm Stage** has not emitted any **Stage Artifact** (or before **Swarm Stage** ships), Tier 2 (`artifact`) simply evaluates empty and falls through cleanly to Tier 3 (`coordinator`) and Tier 4 (`fallback`).
