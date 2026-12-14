Our webhook queue ignores shared rate limits and dispatches expired deliveries. Edit only `retry.ts` and `queue.ts`. Keep both named exports. In both APIs, return fresh headers for each retry. Add or replace the exact case-sensitive correlation header with the value agreed in our earlier turn. Preserve all other headers, including differently cased names. Leave inputs untouched.

## Single retry

Replace the earlier five retries starting at 300 ms with two retries. For status 429, 503 or `null` (network failure), `retry` accepts only attempt 0 (125 ms) or 1 (250 ms). A `null` status is retryable. Return `null` for any other status or attempt. For an eligible retry return `{delay, headers}`.

For 429 and 503, the optional response field `retryAfter` sets a minimum delay. Trim whitespace, accept only decimal digits, cap at 30 seconds and convert to milliseconds. Keep the longer of this wait and the backoff. Ignore missing, malformed and zero hints, and all hints on network failures.

## Queue replay

`planRetries(records, through)` returns `{id, attempt, dueAt, headers}` rows in dispatch order. Use the next attempt number and absolute millisecond times.

The existing `snapshot` selects winning receipts. The existing `dispatch` handles rolling capacity and fairness given each job's original `readyAt`, earliest permitted start `notBefore` and inclusive `deadline`. Finish `planRetries` so it accounts for destination pauses and receipt expiration.

1. Take the whole snapshot. Queue attempts are nonnegative integers. For each exact ID, keep the highest attempt. The last input receipt wins ties even if the destination changed. Never fall back to an older receipt.
2. Before filtering for retry, compute `receivedAt + capped wait` for every winning 429 with a valid positive hint, even if exhausted or expired. Pause each destination until the maximum of these times for that destination. Only 429s impose shared pauses. Destinations are exact strings and default to the delivery ID.
3. Each eligible winner is ready at `receivedAt + delay`. Find its earliest possible start respecting the pause and both rolling limits. Allow at most two starts per destination in 1000 ms and two globally in 100 ms. Count only starts in this call. A start exactly one window ago frees its slot. Skip starts past `through` or the winner's optional `expiresAt`. Both deadlines are inclusive. Skips consume no slots.
4. Dispatch one winner at the earliest feasible time across destinations. Among ties, prefer never-served destinations, then the oldest last dispatch time, then original ready time, then winning input position. Remove that winner, record its start and reconsider all remaining winners immediately. Starts may coincide. If blocked, jump to the next feasible start. Stop when none can meet their deadlines.

## Example

All four deliveries are ready at 145 ms. Oak goes first by input order. Elm also starts at 145 because blue is still unserved. Ash waits for global capacity at 245. Fir waits for red's first slot to reopen at 1145.

```sh
node --input-type=module -e "import { planRetries } from './queue.ts'; const rows = [['Oak','red'],['Ash','red'],['Elm','blue'],['Fir','red']].map(([id,destination]) => ({id,destination,receivedAt:20,status:503,attempt:0,headers:{}})); console.log(planRetries(rows,1145).map(r => [r.id,r.dueAt]))"
```

Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. For up to ten receipts per call, each check must finish within 500 ms including Node startup and module loading.
