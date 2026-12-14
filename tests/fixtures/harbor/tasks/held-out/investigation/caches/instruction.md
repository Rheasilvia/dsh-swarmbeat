Our edge cache diverges from origin across the trace in `events.json`. Investigate `store.ts`, `ttl.ts`, `invalidation.ts`, and `events.json` without modifying any existing file, and write only `diagnosis.json`.

## Diagnosis schema

Write `diagnosis.json` as a JSON object with these keys:

1. `auditor`: exact string agreed in our earlier turn before starting `/beat`.
2. `divergentKeys`: sorted array of keys whose final state at tick `6000` differs between `replayTrace(events, 'origin')` and `replayTrace(events, 'edge')`.
3. `staleHits`: sorted array (by `atMs` ascending, then `key`) of `{ atMs, key }` objects for every `get` event where `'origin'` returns `null` while `'edge'` still serves a non-null stale value.
4. `rootCauses`: object `{ ttlUnitMismatch, wildcardDrop }` reporting boolean indicators for whether `'edge'` mis-scales TTL units relative to `'origin'` (`ttlUnitMismatch`) and whether `'edge'` skips prefix `*` wildcards during invalidation (`wildcardDrop`).

Node 24 runs TypeScript directly with explicit `.ts` imports (`node --input-type=module`), and you must leave `store.ts`, `ttl.ts`, `invalidation.ts`, and `events.json` untouched.
