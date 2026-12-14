Complete the two modules in this small Node ESM ledger. Keep the public export names. Only edit sales.ts and refunds.ts. Values are integer cents.

Both functions take an array of events shaped like `{id, account, cents, state}`. Each id is independent. Only the last occurrence of each id counts. Ignore non-settled final states, deduplicate before filtering, and never mutate the input. Group by the original account string including unusual object keys. Return an array of `[account, total]` in ascending code unit order, omitting zero totals.

Sales count only strictly positive settled amounts. Refunds count only strictly negative settled amounts, expressed as positive magnitudes. Account balances can be reconstructed by subtracting refunds from sales. Test both independently and verify that they compose.
