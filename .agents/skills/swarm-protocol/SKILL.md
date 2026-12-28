---
name: swarm-protocol
description: Check SwarmBeat activation, role permissions, wake delivery, park guards, completion and reopening after command, protocol or lifecycle changes.
---

# Swarm protocol regression checks

Run from the repository root with the Node and pnpm versions in `package.json` and dependencies installed from the lockfile. Record the revision, affected role, trigger, and observed message sequence. Use the scripted scenarios and the sanitized `tests/fixtures/legacy-swarm` session. These tests use temporary directories and require no account, live model, DSH profile or network access. Never edit a user's board or replay their session to run this check. Note: `src/shared/prompts/` imports `.md` files via `vitest.config.ts`, so run ad-hoc checks against `src/` through `vitest` rather than bare `tsx -e`.

## Reproduce

Run each command and check the named cases in the verbose output. A skipped or missing case leaves that check unverified.

```sh
pnpm exec vitest run tests/host/swarm/scenarios.test.ts tests/host/host.test.ts tests/client/client.test.tsx --reporter=verbose -t 'default multi-worker|fork scenario|stall scenario|via /swarmit|pre-rename|across .*done.* and reopen|original board|leaves /beat unregistered|mentions_only:false'
pnpm exec vitest run tests/host/swarm/swarm.test.ts tests/host/host.test.ts --reporter=verbose -t 'rejects /swarmit from spawned worker|refuses /beat reopen|blocks narrator|enforces channel ACLs|auto-starts monitor|board_tools_unlock_pending|warns on unaddressed'
pnpm exec vitest run tests/host/wake.test.ts --reporter=verbose
```

1. **Activation and completion** — A root `/swarmit` with a goal sends one user message; `/beat` is retired from registration, execution, slash menus, and reopening per [ADR-0035](../../../docs/adr/0035-swarm-activation-and-session-history.md). A bare `/swarmit` gives guidance without a follow-up. Fresh workers start with their brief, forked workers inherit context. An unaddressed coordinator `[done]` releases restrictions, and `board_tools_unlock_pending` persists across restart. Historical boards open read-only without rewriting session records, and explicit `/swarmit` reopening adds `[reopened]` at #3 after #2.
2. **Permissions** — A worker cannot activate a nested swarm. Narrators cannot post, channel permissions hold, and resumed workers regain only their assigned tools. If a denial fails, inspect the session origin and role capabilities before changing tool registration.
3. **Missed wakeup & stall recovery** — Under mentions-only mode, a general note does not wake the worker. An addressed post wakes it once and delivers both messages. An unread #1 blocks parking, while an explicitly parked member preserves `mentions_only:false` across `agent/turn-stopping`/`settleAfterTurn`. Monitor timers start on add/reload/reopen without manual test wiring, pre-check for all-waiting stalls, and skip running or quota-paused monitors. For failures capture the trigger sequence, `wait_since`, `last_read_seq`, `last_park_blocked_seq`, phase and delivery count.

Record the passing counts or first failed assertion and reproduction command on the local ticket. For activation failures compare the registered name, goal text, projection key and board head. Keep fixture data immutable. Fix the regression, rerun the failing case and then run `pnpm run check`. Verify real client delivery separately in isolated Web and Desktop profiles.

## Model context and delivery

Follow [ADR-0038](../../../docs/adr/0038-model-context-budget.md). Start with host validation and tool schemas, then role skills. Change recurring instructions only with evidence that both fall short. Compare all variants, the fallback without skill lookup and the actual Desktop request, including system instructions in message history.

Run `pnpm exec vitest run tests/host/agent tests/host/explicit-delivery.test.ts tests/host/wake-triggers.test.ts`. Check `route.targets` and the per-post receipt before interpreting a quoted name or cursor. If a wake attempt lacks confirmation after restart, match its delivery ID to the member session before issuing another request.

## Read-only live session inspection

When diagnosing a live DSH Desktop stall without mutating user state:

- Swarm board & member state: `~/.dsh/profiles/desktop/.swarm-data/<sessionId>/{board.jsonl,members.json,runtime.json}` (or `$DSH_HOME/agy-swarm/<sessionId>/` when `DSH_HOME` is set).
- Compressed session transcripts: `~/.dsh/sessions/<encoded-cwd>/<sessionId>/session.v4.jsonl.zstd` (read via `zstd -dc`, filtering out `hook/invoked` and `hook/result` noise).
- Never edit or replay a user's live `.swarm-data` or profile files during diagnosis.
