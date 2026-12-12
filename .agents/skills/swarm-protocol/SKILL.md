---
name: swarm-protocol
description: Check SwarmBeat activation, role permissions, wake delivery, park guards, completion and reopening after command, protocol or lifecycle changes.
---

# Swarm protocol regression checks

Run from the repository root with the Node and pnpm versions in `package.json` and dependencies installed from the lockfile. Record the revision, affected role, trigger, and observed message sequence. Use the scripted scenarios and the sanitized `tests/fixtures/legacy-swarm` session. These tests use temporary directories and require no account, live model, DSH profile or network access. Never edit a user's board or replay their session to run this check.

## Reproduce

Run each command and check the named cases in the verbose output. A skipped or missing case leaves that check unverified.

```sh
pnpm exec vitest run tests/host/swarm/scenarios.test.ts tests/host/host.test.ts tests/client/client.test.tsx --reporter=verbose -t 'default multi-worker|fork scenario|via /beat|pre-rename|across .*done.* and reopen|original board|bare /beat'
pnpm exec vitest run tests/host/swarm/swarm.test.ts tests/host/host.test.ts --reporter=verbose -t 'rejects /beat|blocks narrator|enforces channel ACLs'
pnpm exec vitest run tests/host/wake.test.ts --reporter=verbose
```

1. **Activation and completion** — A root `/beat` with a goal sends one user message. A bare command gives guidance without a follow-up. Fresh workers start with their brief, forked workers inherit context. An unaddressed coordinator `[done]` releases restrictions. The saved projection opens the original board, and reopening adds `[reopened]` at #3 after #2.
2. **Permissions** — A worker cannot activate a nested swarm. Narrators cannot post, channel permissions hold, and resumed workers regain only their assigned tools. If a denial fails, inspect the session origin and role capabilities before changing tool registration.
3. **Missed wakeup** — Under mentions-only mode, a general note does not wake the worker. An addressed post wakes it once and delivers both messages. An unread #1 blocks parking. The missed-doorbell case intentionally places the cursor out of range, checks the warning and verifies recovery on settlement. For failures capture the trigger sequence, `wait_since`, `last_read_seq`, `last_park_blocked_seq`, phase and delivery count. Check the park guard and wake mode before changing timers.

Record the passing counts or first failed assertion and reproduction command on the local ticket. For activation failures compare the registered name, goal text, projection key and board head. Keep fixture data immutable. Fix the regression, rerun the failing case and then run `pnpm run check`. Verify real client delivery separately in isolated Web and Desktop profiles.
