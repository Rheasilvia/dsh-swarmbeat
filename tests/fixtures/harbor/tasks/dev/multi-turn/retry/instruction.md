Our webhook queue has been replaying stale failures and bursting after rate limits. Update only `retry.ts` and `queue.ts`. Keep both named APIs and the earlier contract, including the correlation header, destination pauses and fair dispatch order.

Change the retry budget to exactly two retries at 125 and 250 ms. Treat a network failure like a 503 for eligibility.

Both APIs receive an optional `retryAfter` response field, separate from outgoing headers. For 429 and 503, honor this minimum wait in whole seconds, capped at 30 seconds. Accept only decimal digits after trimming whitespace. Keep the normal backoff if longer. Ignore absent, malformed and zero hints, and any hint without an HTTP response. Use the same parsing and cap for shared pauses.

In `planRetries(records, through)`, take the whole snapshot. For each exact delivery ID, keep the highest attempt number, breaking ties in favor of the last input receipt, even if the destination changed. Queue attempts are nonnegative integers. Only these winners count for pauses and retries. Never fall back to a superseded receipt.

Add a global limit of two starts in any rolling 100 ms alongside the earlier destination limit. Both windows count only retries dispatched in this call. A start exactly one window ago frees its slot. Simultaneous starts are allowed within both limits. Recalculate when capacity frees up, without holding up other destinations. Omit rows whose actual start would exceed `through` or the winner's optional absolute `expiresAt`. Both deadlines are inclusive. Skipped rows consume no slots.

For small inputs of up to ten receipts per call, each check must finish within 500 ms including Node startup and module loading.

Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. Try this in the workspace.

```sh
node --input-type=module -e "import { planRetries } from './queue.ts'; console.log(planRetries([{id:'order', destination:'shop', receivedAt:0, status:503, attempt:0, headers:{}}], 125))"
```
