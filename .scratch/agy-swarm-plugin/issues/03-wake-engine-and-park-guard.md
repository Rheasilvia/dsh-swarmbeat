# 03: Wake engine and park guard

**What to build:** `WakeEngine` implementing `park` (with stale-`since` wait-check blocking), `evaluatePost` (`FastForwardAuthor` self-wake suppression, `@#channel` waking `seesAllChannels` under `mentions_only: true`, quota-paused resume ignoring `[quota]` notices, missed-doorbell warning diagnostics), lossless wake delivery from `last_read_seq` formatted with `(#a–#b)`, `checkStop` park guard, and turn-end auto-parking.

**Blocked by:** 01: Protocol grammar, schemas, and prompts, 02: Tier 2 board and workspace isolation

**Status:** done

- [x] `swarm_wait` guard blocks parking and returns unread mentions in `(last_read_seq, since]`, recording `last_park_blocked_seq`.
- [x] Waking delivers all visible messages after `last_read_seq` (never `wait_since`), updates `last_nudged_seq`, and formats multi-message headers with `\u2013`.
- [x] `checkStop` and `settleAfterTurn` prevent sleeping through unread mentions and auto-park clean turns.
- [x] Unit tests in `src/packages/wake/tests/wake.test.ts` pass and `pnpm run check` passes.
