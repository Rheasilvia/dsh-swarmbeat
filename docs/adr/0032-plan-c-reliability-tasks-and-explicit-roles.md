# 0032. Plan C reliability hardening, structured tasks, and explicit roles

- **Status**: Accepted
- **Implementation**: Implemented
- **Date**: 2026-12-23
- **Amends**: [ADR-0003](0003-hybrid-tier2-disk-and-dsh-projection-sync.md), [ADR-0022](0022-native-protocol-calibration-and-dsh-host-boundaries.md), [ADR-0025](0025-css-modules-bundle-and-ci-optimization.md), [ADR-0031](0031-resilient-multiplexed-board-stream-and-host-nonblocking-io.md)

## Context

Comparative auditing against the Antigravity Native Swarm runtime identified thirteen concrete gaps across storage safety, delivery observability, structured coordination, explicit roles, lifecycle retirement, stall detection, and historical replay:

1. Truncated or malformed `members.json`, `runtime.json`, or torn `board.jsonl` tails could silently downgrade `killed` or `finished` flags or overwrite the damaged original on reload.
2. Concurrent writable mounts targeting the same canonical directory lacked a single-writer lease, allowing sequence collisions.
3. Repeated `post_message` retries lacked scoped idempotency, delivery receipts were not tracked per recipient, and `read_board` lacked directional member/kind/task filtering.
4. `api-reviewer` added with `role: "verifier"` was silently coerced to a writable `worker`, while `verifier-1` received a Verifier badge despite running with a `worker` system prompt and Stage write permission.
5. Task progress relied on free-form Narrator `view.json`, with no Host-authoritative task graph, independent verdict binding to immutable Stage generation IDs, graceful retirement, passive stall detection, or checkpointed historical cut replay beyond 4,000 events.

## Decisions

### 1. Storage hardening, torn-log recovery, and single-writer lease (extends ADR-0003)

- Preserve the canonical 15-field `members.json` schema untouched for backwards compatibility. Place all v2 extensions (`duty`, `public_role`, `confinement`, `legacy_role_origin`, `retired`, `retired_at`, `retired_seq`, `monitor_mode`, `monitor_mode_explicit`, `monitor_threshold_ms`, `stall_alert`) in `runtime.json` with `format_version: 2` emitted only when v2 extensions are present.
- Validate `members.json` and `runtime.json` strictly on mount (`BoardStorageError` preserving original files verbatim and surfacing HTTP `503` via the read-only bridge). Quarantine torn `board.jsonl` tails with `incomplete_history` diagnostics instead of dropping or overwriting evidence.
- Enforce canonical-path single-writer ownership via `BoardWriterLease` (`writer-lock.ts`) without blocking read-only readers or sibling boards.

### 2. Idempotent posting, delivery receipts, and directional board search

- Scope optional `request_id` idempotency keys to `(board, sender)` using canonical intent hashing (`idempotency.ts`). Duplicate retries return `{ duplicate: true, seq, warnings, head }` without re-waking members.
- Persist per-recipient delivery receipts (`unknown_target`, `suppressed`, `queued`, `admitted`, `failed`, `unknown`) and read statuses separately from `last_read_seq` in `receipts.ts`, exposed via read-only `GET /api/agy-swarm/messages/delivery` and `read_board{include_delivery: true}`.
- Add composable `member`, `direction` (`authored | addressed | either`), `kind`, `task_id`, `thread_id`, and `query` filters while keeping targeted lookups non-advancing on `last_read_seq`.

### 3. Explicit five public identities on four native roles (amends ADR-0022)

- Keep the four canonical wire roles (`coordinator`, `worker`, `monitor`, `narrator`). Represent **Verifier** as `role: "worker"` plus `duty: "verifier"` and `public_role: "verifier"` in `runtime.json`.
- Allow explicit `add.role` (`worker | verifier | monitor | narrator`), enforce reserved alias conflict checks, forbid adding `coordinator`, and align system prompts, action enums, and tool denials across all five public identities × three prompt variants (`base`, `coordination`, `sizing`).
- Apply monotonic tool guards and read-only sandbox verification (`confinement: 'verified' | 'unverified'`) for Verifiers; unverified confinement disables shell, terminal and code execution tools and blocks independent acceptance approval.
- During independent review, keep browser checks local. A Worker can run a one-shot check and save observations. The Verifier independently checks the results under the read-only sandbox. A Desktop trial exposed world-writable permissions, wildcard browser listeners and an attempted shared browser connection. While a Verifier is attached, use the available DSH tool guard to reject these observed direct command patterns in shell and program tools. This narrow guard cannot inspect scripts loaded from disk or enforce network isolation. The DSH sandbox remains the authority for confinement.

### 4. Structured tasks, Host progress, and independent Verifier acceptance

- Add `tasks.json` and append-only `events.jsonl` (checkpointed every 250 events) via `BoardTaskStore` and `BoardEventsLog`, exposed through role-authorized `swarm{action:"task"}` and read-only `GET /api/agy-swarm/tasks`.
- Separate task `owner`, `waiting.provider_type`/`provider_id`, and `reviewer_id` (`ordinary | independent`). Require optimistic `expected_revision` checks on mutations and bind verdicts atomically to `(task_id, submission_id, expected_revision, assignment_version, stage.generationId, confinement === 'verified')` with `request_id` idempotency.
- Render Host-tracked progress (`HostTaskOverview`) separately from demarcated **Narrator** commentary so stale or conflicting `view.json` summaries never override authoritative task state.

### 5. Monitor modes, graceful retirement, and historical cut replay

- Add board-level `monitor_mode` (`off | passive | active`) controlled by Coordinator-only `swarm{action:"monitor"}`. Priority: explicit board setting > existing live Monitor (`active`) > default `passive` (20 min threshold, zero virtual members/seats/posts/wakes, single alert per `incident_key` at unchanged `head`). Suppress false alerts during user waits, manual/quota pauses, active work, pending wakes, or finished rounds; invalidate stale callbacks and `[stall]` posts via generation tokens.
- Add Coordinator-only `swarm{action:"retire"}` (`member-retire.ts`). Reject active turns, unconfirmed stops, manual pauses, unfinished owned tasks, pending independent reviews, and dirty/unmerged owned workspaces (checking both git worktrees and non-git `share` copies without deleting files). Successful retirement sets `retired: true` (keeping `killed: false`), frees live worker quota, reserves the name, preserves history, emits `member_retired`, and blocks mentions, timers, tools, and external resume.
- Add pure `reconstructBoardCut` (`src/shared/replay.ts`) matching `BOARD_EVENT_CUT_PHASES` (`pre_post`, `post_commit`, `between_posts`) and read-only `GET /api/agy-swarm/history` with `beforeBoardSeq` and checkpoint seeking. Surface `HistoricalCutBar` (`Viewing #N of M`, `Return to Live`, `Incomplete history`) in `SwarmGraphPanel` without embedding full history in SSE frames.

### 6. Bundle and tarball budget amendment (amends ADR-0025 and ADR-0031)

To absorb all thirteen tickets without inflating client bundle size or prompt compression:

- **Reclamation (Step 0)**: Removed `papaparse` and `@types/papaparse` (replaced with a compact RFC-4180 parser in `stage-data-parser.ts`) and deduplicated 362 EN/ZH locale keys into `src/client/domain/locales/{core,extended}.ts`.
- **Measured before vs. after** (Node `24.22.3`, gzip level 9):

| Artifact                      | Baseline (`df91504f`) |        Baseline cap |        Final Plan C |                              Final cap |
| ----------------------------- | --------------------: | ------------------: | ------------------: | -------------------------------------: |
| `lib/client.js` (raw / gz9)   |   499,427 / 139,200 B | 500,000 / 140,500 B | 498,787 / 138,349 B |        500,000 / 140,500 B (unchanged) |
| `lib/prompts.br`              |              10,892 B |            11,500 B |            10,869 B |                   11,500 B (unchanged) |
| `lib/commands.js` (raw / gz9) |         1,720 / 837 B |     2,000 / 1,000 B |       1,720 / 837 B |            2,000 / 1,000 B (unchanged) |
| `lib/tools.js` (raw / gz9)    |           167 / 148 B |         256 / 256 B |         167 / 148 B |                256 / 256 B (unchanged) |
| `lib/index.js` (raw / gz9)    |    275,038 / 79,322 B |  285,000 / 82,500 B |  349,893 / 99,048 B | **368,000 / 104,500 B** (+5% headroom) |
| Packed `.tgz`                 |             265,878 B |           272,000 B |           288,547 B |           **302,000 B** (+5% headroom) |

- **Rejected alternative**: Splitting host orchestration into external runtime dependencies would add install/resolution risk inside DSH profiles and violate the single-bundle plugin contract. Updating `lib/index.js` and `.tgz` caps explicitly preserves ~5% headroom while keeping `lib/client.js` and `lib/prompts.br` strictly below their original limits.

### 7. Checks following the winter market Desktop trial

A Worker read a long mention twice through a channel view and still received 39 stop reminders. The team also reported acceptance of a task with a reviewer but no author or submission. The following changes apply to those specific paths.

- Record an exact read for each addressed post actually returned by a board tool. Keep the sequential cursor conservative across omitted mentions. On a repeated stop, deliver the full post and record the read only after the host admits the exact message in the same turn.
- Route generated briefs to the owner and leading mentions. Preserve contacts in the body, ordinary board mentions and valid task and thread references. A reference alone grants no assignment.
- Check current independent tasks before closing. After reopening, check tasks acted on in the new round. A Worker submits evidence and a different Verifier accepts the current submission. Recheck the underlying evidence before finishing. Leave untracked work and ordinary tasks under Coordinator judgment.
- Expose a failed turn separately from normal waiting. A fresh message may resume work. Failure does not automatically repeat a model request or close the swarm.

The host bundle measured 354,500 bytes raw and 106,386 bytes at gzip level 9 on Node 24.24.0. The previous bundle at `6e69171` used 104,463 of 104,500 compressed bytes. Raise the host gzip limit to 108,000 bytes for persisted read receipts, recovery and independent acceptance checks. Keep all other limits, including prompts, client and tarball, unchanged.

### 8. Plan C UI polish and client bundle cap alignment

The All-A board refactor replaces flat task lists, permanent banners and split replay controls with Thread accordions, a multi-segment stacked progress bar, a collapsed Narrator disclosure, inline Thread pills and focus bar on the Board, inline row-2 member direction controls, a header Stall capsule disclosure, a merged Graph replay transport bar, Thread sectors and reviewer inclusion across Mentions and Hive, amber unverified-confinement warnings, `phase === 'failed'` member states and revision-tooltip `generationId` handling in Stage.

Before adjusting any budget, we deleted `HistoricalCutBar.tsx`, `.postTargets`, `.directionBar`, `.clearButton` and the unused `board.clearFilters` key, reused overview pill/button classes in `HostTaskOverview`, unified `--swarm-warn-bg` and `--swarm-error-bg` tokens, converted longhand CSS transitions to explicit shorthands, and deduplicated repeated Zod primitives in `src/shared/{stream,wire,view}-schema*.ts`. That reclaimed 4,432 bytes raw in `lib/client.js` (509,396 B -> 505,008 B raw, 140,812 B at gzip level 9) and ~1.05 KB raw in `lib/index.js`. Raise the `lib/client.js` budget to `515,000 B` raw and `144,000 B` at gzip level 9 and align the packed tarball cap to `310,000 B` (measured `303,307 B` via `pnpm pack`, matching the §6 proportionality rule), while keeping host (`368,000 / 108,000 B`), prompts (`11,500 B`), commands and tools limits unchanged.

### 9. PR-1 task reads, bounded wake handoff, and Stage file-identity persistence

Following `fa6930f84a5df865be0a004d1dc4b7e10d3264a7` (where `lib/index.js` used `107,972` of `108,000` gzip-9 bytes), PR-1 adds three host reliability changes:

- Bounded `task get` projections (returning `task`, latest verdict, and at most two distinct submissions referenced by `active_submission_id` and that verdict), unfiltered and intersection-filtered `task list` without internal `assign_requests`, and flat task arguments validated alongside legacy `payload`.
- Bounded wake excerpts (`<= 900` UTF-16 units per post, `<= 3,500` total, serialized `UserMessage <= 1,300 B` on `14,563 B` single-post fixtures), omitted-mention cursor protection across author replies, separate queue/turn-entry/read tracking in `WakeHandoffTracker` (`handoff.ts`) with lost-handoff recovery, and response-time `read_seq`/`queued`/`suppressed`/`unresolved` snapshots on `post_message`.
- Persisted Stage `(generationId, sha256, identity)` fingerprints in `stage.json` (`openContainedFile` single-fd read) so explicit same-file republishes keep approval (`unchanged: true`) while edits and same-byte atomic replacements rotate generation and invalidate acceptance once across restarts.

Before adjusting any budget, we applied:

- `outputOptions: { comments: false }` on host entry builds in `tsdown.config.ts` (stripping 130 `/* @__PURE__ */` comments; `-2,083 B` raw / `-163 B` gz9).
- Removal of seven zero-reference host exports (`readJsonLines`, `isBoardKeyMounted`, `isDirWritableLocked`, `readSeqFloor`, `writeSeqFloor`, `SwarmChannelOpSchema`, `resolveWorkerPromptChannels`) and two zero-caller internal methods (`MonitorTimerRegistry.resumeLive`, `StallController.onReopen`).
- Deduplication and consolidation across `isExistingDirectory`, `excludeDirsForRoot`, `isPlainObject`, `openContainedFile`, `stage.ts` (`#loc`/`#reconcile`), `board.ts` namespace imports, `delivery.ts` unified single/multi-post loop, `handoff.ts`, `task-actions.ts`, `tool-schemas.ts`, and `view-schema.ts` `actionPair` (`-4,715 B` raw / `-712 B` gz9 total on `lib/index.js` vs initial PR-1 build, and `-451 B` raw / `-45 B` gz9 on `lib/client.js` vs `fa6930f`).

Rejected alternatives (measured on Node `v24.22.3`):

- Splitting `SwarmPromptSuggestionViewSchema` and `StageArtifact{Kind,View}Schema` into leaf files saved `0 B` in `lib/index.js` and added `+166 B` raw / `+48 B` gz9 to `lib/client.js` (reverted).
- `esbuild` re-minification (`target: 'node24'`, `legalComments: 'none'`) cut raw to `367,175 B` but worsened gzip-9 to `113,895 B` (`+2,463 B` worse than Rolldown).
- Rolldown `treeshake.manualPureFunctions` saved only `17 B` raw / `7 B` gz9 because chained `.transform(...)` calls remain opaque.
- Removing `reminder`/`text`/`note` from `buildDeferredWaitResult` increased trunk gzip-9 from `107,972 B` to `107,973 B` (`+1 B`).
- Externalizing host runtime logic or weakening recovery/safety checks violates the single-bundle plugin contract.

Measured parent vs PR-1 candidate (Node `v24.22.3`, `pnpm 12.21.0`, gzip level 9):

| Artifact                 | Parent `fa6930f` | Candidate PR-1 | Signed delta |                Limit |
| ------------------------ | ---------------: | -------------: | -----------: | -------------------: |
| `lib/index.js` raw       |          357,574 |        364,374 |       +6,800 |  368,000 (unchanged) |
| `lib/index.js` gzip-9    |          107,972 |        110,720 |       +2,748 | **111,000** (+3,000) |
| `lib/client.js` raw      |          504,762 |        504,311 |         -451 |  515,000 (unchanged) |
| `lib/client.js` gzip-9   |          141,242 |        141,197 |          -45 |  144,000 (unchanged) |
| `lib/commands.js` raw    |            1,720 |          1,720 |            0 |    2,000 (unchanged) |
| `lib/commands.js` gzip-9 |              837 |            837 |            0 |    1,000 (unchanged) |
| `lib/tools.js` raw       |              167 |            167 |            0 |      256 (unchanged) |
| `lib/tools.js` gzip-9    |              148 |            148 |            0 |      256 (unchanged) |
| `lib/prompts.br`         |           11,120 |         11,231 |         +111 |   11,500 (unchanged) |
| Packed `.tgz`            |          303,595 |        306,571 |       +2,976 |  310,000 (unchanged) |

With operator approval, raise only the `lib/index.js` gzip-9 limit from `108,000 B` to `111,000 B` and keep all other nine artifact limits unchanged.

### 10. PR-2 Executor model settings, board-independent catalog, and startup fixes

Following PR-1 (`8c35136`, where `lib/index.js` used `110,720` of `111,000` gzip-9 bytes and packed `.tgz` used `306,571` of `310,000` bytes), PR-2 adds profile-wide volatile Executor model and effort settings across host, client, and documentation:

- Volatile `executorProvider`, `executorModel`, and `executorEffort` settings sampled once per `swarm add` batch across all active boards in the profile (leaving Coordinator on DSH's native selector and existing members unchanged), removal of `provider`/`model` arguments from `SwarmAddArgsSchema` (explicitly rejecting them with `invalid_request` directing callers to `/swarmit settings` or `swarm model`), board-independent `GET`/`HEAD` `/api/agy-swarm/models` with provider and metadata failure isolation, distinct model-facing (`subagentModelSelection` disabled denies non-parent switches) vs user-settings (`forSettings`) route policy semantics matching DSH `0.3.0-rc.5`, fresh-helper-of-forked-parent startup without `agent has no active runtime owner`, and Verifier read-only sandbox confinement (`forceReadOnlySandbox` and reserved `run_code` guard).
- Client `/swarmit settings` `ExecutorModelFields` with provider-qualified slash-safe keys, effort-choice validation, unavailable saved selection recovery, `Reset` to inherited base, and bilingual locales/docs (`locale/{en,zh}.json`, `README*.md`, `docs/DETAIL*.md`, [ADR-0024](0024-in-chat-settings-and-volatile-profile-config.md)).

Before adjusting any budget, we applied zero-behavior-loss simplifications:

- Separated `src/shared/models-schema.ts` from `wire-schemas.ts` (avoiding pulling client-only Zod schemas into `lib/index.js`) and validated host catalog responses inline in `listDshSettingsModels` while preserving `SwarmModelsApiResponseSchema` for client and tests.
- Consolidated shared helpers (`errorMessage` in `src/host/platform/fs.ts`, `jsonResponse` in `src/host/stage-content.ts`, `createDirectReadOnlyRoute` in `src/host/http-api.ts`, `formatReasoning` in `model-catalog.ts`, `volatileStr` and `read` in `config.ts`, `failSettings` in `model-selection.ts`, `fail()` in `persisted-reader.ts`, shared Zod schemas in `task-actions.ts`/`task-verdict-actions.ts`, and `post_message` description deduplication in `tool-definitions.ts`).
- Removed dead client code (`UiPreferencesSchema` in `src/client/state/preferences/store.ts` and `filterAndSortTableRows` in `src/client/features/board/stage-data-parser.ts`), simplified `settings-draft.ts`, and removed legacy `add.provider`/`add.model` branches and redundant role-prompt settings prose (`-2,970 B` raw / `-386 B` gz9 on `lib/index.js` and `-1,053 B` on `.tgz` vs initial PR-2 build).

Rejected alternatives (measured on Node `v24.22.3`):

- Splitting `omitUndefined` out of `stream-schemas.ts` saved `0 B` because `src/host/projection.ts` imports `SwarmProjectionSnapshotSchema` (reverted).
- Stripping `lib/types/index.d.ts` (`74,440 B` raw / `13.78 kB` gz9) would break Cordis `agySwarm` module augmentation for downstream consumers.
- Externalizing host runtime dependencies or weakening catalog/confinement/startup checks violates the single-bundle plugin contract.

Measured PR-1 parent vs PR-2 candidate (Node `v24.22.3`, `pnpm 12.21.0`, gzip level 9):

| Artifact                 | PR-1 `8c35136` | Candidate PR-2 | Signed delta |                Limit |
| ------------------------ | -------------: | -------------: | -----------: | -------------------: |
| `lib/index.js` raw       |        364,374 |        366,704 |       +2,330 |  368,000 (unchanged) |
| `lib/index.js` gzip-9    |        110,720 |        111,780 |       +1,060 | **112,000** (+1,000) |
| `lib/client.js` raw      |        504,311 |        513,694 |       +9,383 |  515,000 (unchanged) |
| `lib/client.js` gzip-9   |        141,197 |        143,713 |       +2,516 |  144,000 (unchanged) |
| `lib/commands.js` raw    |          1,720 |          1,720 |            0 |    2,000 (unchanged) |
| `lib/commands.js` gzip-9 |            837 |            837 |            0 |    1,000 (unchanged) |
| `lib/tools.js` raw       |            167 |            167 |            0 |      256 (unchanged) |
| `lib/tools.js` gzip-9    |            148 |            148 |            0 |      256 (unchanged) |
| `lib/prompts.br`         |         11,231 |         11,236 |           +5 |   11,500 (unchanged) |
| Packed `.tgz`            |        306,571 |        311,040 |       +4,469 | **312,000** (+2,000) |

With operator approval, raise `lib/index.js` gzip-9 from `111,000 B` to `112,000 B` and packed `.tgz` from `310,000 B` to `312,000 B`, and keep all other eight artifact limits unchanged.

## Consequences

- Existing v1 boards and 15-field `members.json` files continue loading read-only without rewriting legacy files; corrupted metadata fails loudly with preserved originals.
- Legacy untracked workflows (`/swarmit`, `/beat`, Fork, three workspace modes, manual pause, finish/reopen) remain operational with zero mandatory task, monitor, or narrator calls.
- Host-side storage, task, delivery, retirement, monitor, and replay APIs remain strictly read-only over HTTP (`GET`/`HEAD`/`SSE`).
- Real DSH Web and Electron Desktop candidate installations must still run separately in an environment with `dsh` CLI and built `DSH_SOURCE` before any public release.
