# Coding Standards

Judgement-call conventions enforced during `/code-review` (mechanical rules live in `oxlint`, `tsconfig.json`, `.dependency-cruiser.cjs`, and `pnpm run verify:no-comments`).

## Wake & Lifecycle Atomicity

- Keep board state checks (`checkStop`, `unreadFor`) and synchronous lifecycle commits (`transitionMember`) in the same synchronous turn of execution. Never `await` inside an empty-result branch before parking, or concurrent wakes arriving during the yield will be dropped.

## Single Domain Authority (`@shared`)

- Derive member states via `deriveMemberState` and role permissions via `getRoleCapabilities` rather than comparing raw `status` or role strings.
- When evaluating whether a post wakes a peer or channel, restrict `parseMentions` rosters to live non-self members and non-archived channels.

## Cross-Role Prompt Isolation (ADR-0014)

- Keep `src/shared/prompts/shared/` fragments valid for every role that includes them. Never add posting or title-setting instructions to fragments shared by read-only `narrator`; keep role-specific rules under `src/shared/prompts/roles/`.

## Real-Seam Testing

- Drive public tool and lifecycle seams (`executeTool`, `onTurnStart`, `settleAfterTurn`, `agent/turn-stopping`) in tests and scripted adapters instead of manually invoking internal orchestrator wiring on production's behalf.
- Keep scripted turn loops aligned with real DSH turn-stopping settlement (`checkStop` + `settleAfterTurn`), including after `swarm_wait`.

## Persistence Parity (ADR-0003)

- Keep `members.json` strictly at the 15 native fields (`NATIVE_MEMBER_KEYS`). Host-internal runtime flags (such as `board_tools_unlock_pending`) belong exclusively in `runtime.json`.

## Host Seams & Naming Hygiene (ADR-0020)

- Drive `src/host/` and `src/shared/` tests strictly through public `@host/*` and `@shared/*` entry points with zero host test allowlists in `.dependency-cruiser.cjs`.
- Keep DSH version probing and optional Cordis service lookups centralized in `src/host/dsh-compat.ts`, passing compat helpers explicitly into nested `src/host/adapter/fork/` modules instead of introducing deep relative imports.
- Keep small 3–6 file flat groups un-nested (such as `src/shared/prompts/{capabilities,roles}/`) and omit parent-directory prefixes or suffixes on files inside subdirectory modules.
