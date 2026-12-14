Our webhook queue has been replaying stale failures. Update only `retry.ts` and `queue.ts`. Keep both named exports, the earlier request and result formats, correlation header, retry classification and immutability rules.

Allow exactly two retries with delays of 125 and 250 ms. Treat a network failure like a 503 for eligibility.

Both APIs now accept an optional `retryAfter` response field, separate from the outgoing request headers. For 429 and 503, honor this minimum wait in whole seconds, capped at 30 seconds. Accept only decimal digits after trimming whitespace. Keep the normal backoff if it is longer, the hint is absent or malformed, or there was no HTTP response.

In `planRetries(records, through)`, receipts can arrive out of order. For each exact delivery ID, keep the highest attempt number, breaking ties in favor of the last receipt in the input. Apply the revised retry policy and deadline only after picking these winners. A completed delivery, exhausted budget or later due date must suppress earlier failures. Return rows sorted by increasing due time, breaking ties by the winning receipts' input order. Queue receipts have nonnegative integer attempt numbers.

Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. Try this in the workspace.

```sh
node --input-type=module -e "import { planRetries } from './queue.ts'; console.log(planRetries([{id:'order', receivedAt:0, status:503, attempt:0, headers:{}}], 125))"
```
