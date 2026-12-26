# Coding Standards

Judgement-call conventions enforced during `/code-review` (mechanical rules live in `oxlint`, `tsconfig.json`, `.dependency-cruiser.cjs`, and `pnpm run verify:*`).

## Wake & Lifecycle Atomicity

- Keep board state checks (`checkStop`, `unreadFor`) and synchronous lifecycle commits (`transitionMember`) in the same synchronous turn of execution. Never `await` inside an empty-result branch before parking, or concurrent wakes arriving during the yield will be dropped.

## Single Domain Authority (`@shared`)

- Derive member states via `deriveMemberState` and role permissions via `getRoleCapabilities` rather than comparing raw `status` or role strings.
- When evaluating whether a post wakes a peer or channel, restrict `parseMentions` rosters to live non-self members and non-archived channels.

## Cross-Role Prompt Isolation (ADR-0014)

- Keep `src/host/agent/prompts/shared/` fragments valid for every role that includes them. Never add posting or title-setting instructions to fragments shared by read-only `narrator`; keep role-specific rules under `src/host/agent/prompts/roles/`.

## Real-Seam Testing

- Drive public tool and lifecycle seams (`executeTool`, `onTurnStart`, `settleAfterTurn`, `agent/turn-stopping`) in tests and scripted adapters instead of manually invoking internal orchestrator wiring on production's behalf.
- Keep scripted turn loops aligned with real DSH turn-stopping settlement (`checkStop` + `settleAfterTurn`), including after `swarm_wait`.
- Assert independent invariants in build-artifact tests (for example, unique compiled selectors, preserved entry contracts, and real runtime behavior) instead of tautologically re-running the production transform with the same configuration.

## Persistence Parity (ADR-0003)

- Keep `members.json` strictly at the 15 native fields (`NATIVE_MEMBER_KEYS`). Host-internal runtime flags (such as `board_tools_unlock_pending`) belong exclusively in `runtime.json`.

## Host Seams & Naming Hygiene (ADR-0020)

- Drive `src/host/` and `src/shared/` tests strictly through public `@host/*` and `@shared/*` entry points with zero host test allowlists in `.dependency-cruiser.cjs`.
- Route all host SQLite and board log/file storage through `@host/persistence` (`core/` → isolated `board/` and `sqlite/` domains); keep `src/host/service/` free of `node:fs`, `node:sqlite`, and `http/` imports, own inbound/outbound ports in `src/host/service/ports.ts`, wire concrete adapters and HTTP routes in `src/host/index.ts`, and keep `src/host/http/` free of direct `persistence/` imports. Use `SessionExecutor*` consistently across persistence, service, ports, and HTTP rather than `preferences` (which is reserved for client UI display preferences).
- Keep DSH version probing and optional Cordis service lookups centralized in `src/host/dsh-compat.ts`, passing compat helpers explicitly into nested `src/host/adapter/fork/` modules instead of introducing deep relative imports.
- Keep small 3–6 file flat groups un-nested (such as `src/host/agent/prompts/{capabilities,roles}/`) and omit parent-directory prefixes or suffixes on files inside subdirectory modules.

## Client Seams & Feature Locality (ADR-0021)

- Drive all `src/client/` tests strictly through `@client` and `@client/{sync,prefs,ui}` with zero client test allowlists in `.dependency-cruiser.cjs`.
- Reserve `src/client/domain/` for genuinely cross-feature pure modules (`locales/`, `prompt-suggestion/`, `board-messages.ts`, `workstream.ts`, `member-display.ts`, `swarm-surface-state.ts`, `canvas-viewport.ts`, `token-usage.ts`); keep single-feature pure `.ts` modules inside their owning `src/client/features/{board,overview,stage,graph,chat,session}/` directory.
- Respect the cross-feature unidirectional DAG enforced in `.dependency-cruiser.cjs`: `stage/`, `graph/`, `chat/`, and `session/` are isolated leaf features; `overview/` may import only `stage/`; `board/` composes `overview/`, `stage/`, and `graph/` and passes explicit state/action props rather than leaking `BoardViewContext` into leaf features.
- Route all cross-layer imports of `state/board-sync/` and `state/preferences/` through their `index.ts` boundaries, and keep DSH slot registrations (`slots/`) and host bridges (`bridges/`) encapsulated inside `src/client/dsh/`.
- Name modules after their concrete subdomain responsibility (for example, `board-sync/state-machine.ts`, `layout/topology.ts`, `apply-client-plugin.ts`) instead of opaque one-word names where context is ambiguous, and omit parent-directory prefixes or suffixes (including composite-directory tokens like `sync-*` under `board-sync/`) across `src/` and `playground/`.

## Frontend Engineering Standards

- **React 19 Hooks, Effects & I/O Boundaries**: Never derive render state in `useEffect`, construct inline context values, use object literals as default props, or key dynamic lists by array index (all enforced as `error` by `.oxlintrc.json`). Guard polling/visibility hooks against hidden tabs (`document.visibilityState === 'visible'`) and unchanged stream status transitions (`useHostTasks`). Validate every untrusted `fetch().json()` response with explicit runtime guards before casting (`useHistoricalReplay`).
- **CSS Token Single-Source & Dark-Mode Parity**: Map all host `--dsw-*` CSS variables and `light-dark(...)` fallback colors once inside `src/client/components/tokens.module.css`. Component stylesheets under `src/client/` must consume semantic `--swarm-*` tokens only (with `#000`/`#000000` permitted strictly for `mask-image` alpha stops), import `tokens.module.css` / `primitives.module.css` before local `*.module.css`, and compose primitives via `cx()` (enforced by `verify:client-styles`).
- **WCAG 2.2 Level AA & Hit Areas**: Maintain >= 4.5:1 text contrast across both light and dark modes (avoid fading interactive labels via low `opacity`). Keep visible text inside every control's accessible name (SC 2.5.3 Label in Name; mark decorative count badges `aria-hidden="true"` instead of overriding `aria-label`). Keep standalone interactive controls >= 24×24px (SC 2.5.8) using transparent `::after` hit-area expansion or `min-height: 24px` when compact visuals are required; inline prose links (such as `#seq` jumps) use the WCAG inline exemption. `StageDocumentViewer` intentionally renders PDF `<iframe src={blobUrl}>` without `sandbox` so Chromium's built-in PDF viewer plugin remains functional on local blob artifacts, while HTML artifacts strictly use `StageHtmlSandboxFrame` with an explicit sandbox attribute.
- **Semantic Testing & Zero `data-testid`**: Keep `src/client/`, `playground/`, and all client/Playground/E2E tests free of `data-testid` attributes, `[data-testid]` CSS selectors, and `*ByTestId` queries (enforced by `verify:client-styles` and `verify:client-tests`). Query UI by accessible role, label, or visible text (`getByRole`, `getByLabelText`, `getByText`), drive interactions with `userEvent` (reserving `fireEvent` for low-level pointer drags, wheel/scroll/media events, and `<input type="range">` changes), and verify interactive views with `expectNoA11yViolations` (`axe-core`).
