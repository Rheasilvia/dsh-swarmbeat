Finance suspects one of two settlement paths is truncating amounts. Investigate both against our earlier audit decision. They may agree and still be wrong. Run `node replay.mjs` offline on Node 24 for the actual close order and amounts. Each traces.json record is `[batch,id,revision,state,gross,refund]`. Use batches.ts as the authoritative close logic. Trace positions are zero-based raw array indices. Work read-only except for a new findings.json.

Write exactly four keys. Set `audit` to the prior decision code. For `left` and `right`, supply an object with these five fields.

- `cause` is the algorithm actually used by the full path, including its caller. Choose `truncate-net` (floor the final quotient), `per-row` (round each row's net separately), `per-leg` (round gross and refund totals separately) or `correct`.
- `failures` lists all incorrect batch names in replay order.
- `delta` is the signed sum of actual minus audited amounts over all batches.
- `first` is the evidence object for this path's earliest failure.
- `control` is the first batch name where this path is correct and the other is wrong.

The fourth key `shared` is an array of evidence objects in replay order for all batches where the two paths agree on an incorrect amount. Every evidence object must have exactly `batch`, `indices` (all contributing trace positions, ascending), `gross`, `refund` (batch totals), `actual` and `expected`. Use numbers for amounts.
