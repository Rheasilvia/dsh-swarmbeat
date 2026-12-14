Update our sliding-window rate limiter in `window.ts` and `limiter.ts` only. Keep `consumeWindow` exported from `window.ts` and `checkLimits` exported from `limiter.ts`.

## Updated rules

Replace the earlier burst of 5 per 2000 ms with **burst 3 per 500 ms**, while retaining everything else from the earlier turn's contract:

1. Process `requests` in ascending `at` order (breaking ties by original input order) and return `{ id, allowed, remaining, resetAt, headers }` rows in that dispatch order.
2. Isolate buckets by `(tenant, route)` using prototype-safe storage, where `route` defaults to `'default'` and `cost` defaults to `1`. Keep `(tenant, route)` pairs distinct even if `tenant` contains colons or delimiters.
3. Prune timestamps `<= at - 500` (so an admission at `t = 0` frees its capacity at `t = 500`).
4. If `cost` is not a positive integer or exceeds `3`, deny without consuming slots (`allowed: false`, current `remaining`, `resetAt: null`).
5. Admit when `activeSlots.length + cost <= 3`, recording `cost` timestamps at `at` and returning `remaining = 3 - activeSlots.length` and `resetAt = activeSlots[0] + 500`. Otherwise deny without consuming slots, returning current `remaining` and `resetAt = activeSlots[needed - 1] + 500` where `needed = activeSlots.length + cost - 3`.
6. Return fresh `headers` for every decision without mutating input headers, setting exact case-sensitive `X-Limiter-Id` to the correlation value agreed in our earlier turn and leaving differently cased headers untouched.

Node 24 runs TypeScript directly with explicit `.ts` imports (`node --input-type=module`).
