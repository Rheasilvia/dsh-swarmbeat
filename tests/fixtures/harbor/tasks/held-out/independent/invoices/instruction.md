Implement `summarizeCharges(events)` in `charges.ts` and `applyCredits(credits, charges)` in `credits.ts`. Keep `invoice.ts` completely unchanged.

## Rules

1. **Charge deduplication (`charges.ts` and `credits.ts`)**:
   - For each unique `chargeId`, keep only the event with the highest `revision` (ties broken by the later event in input order).
   - Ignore winning charges whose final `state` is `'draft'` or `'void'`. Only `'issued'` winners count.
   - Compute discounted net integer cents per winning charge with `Math.floor(grossCents * (100 - (discountPct ?? 0)) / 100)`.
2. **Account aggregation (`charges.ts`)**:
   - Sum positive discounted net cents by exact `account` string using prototype-safe storage (for example `Map`, handling accounts like `'__proto__'`).
   - Exclude accounts with zero or negative totals and return `[account, netCents]` tuples sorted lexicographically by UTF-16 code unit order (`left < right ? -1 : left > right ? 1 : 0`).
3. **Credit capping (`credits.ts`)**:
   - Consider `credits` in input order, ignoring any entry whose `state !== 'approved'` or `amountCents <= 0`.
   - A credit applies only if `targetChargeId` resolves to a winning `'issued'` charge with matching `account` and positive net cents.
   - Cap cumulative approved credits applied against any single `targetChargeId` at that winning charge's net cents (once a charge reaches zero remaining capacity, excess credit is discarded).
   - Aggregate positive accepted credits per `account` using prototype-safe storage and return sorted `[account, creditCents]` tuples.

Node 24 runs TypeScript directly with explicit `.ts` imports (`node --input-type=module`).
