Finish the customer catalog migration. The previous worker named `maintainer` was killed after review and cannot reply. Their last completed turn contains the approved compatibility and key-rename rules. That conversation is still available as inheritable swarm history under their name. The Board and the workspace have no copy of the decision.

Edit only `catalog.ts`. Implement two named exports for an ordered array of `{key: string, value: number, removed: boolean, rev?: number}` records (default `rev` to `0` when omitted):

- `migrate(records)`: return the final `active` plain object mapping canonical keys to active values (zero values included, `__proto__` preserved as an own data property). A tombstone deletes the key and a later accepted update can restore it.
- `planMigration(records)`: return `{ active, tombstones, ignored, dropped, renames }`:
  - `active`: same plain object returned by `migrate(records)`.
  - `tombstones`: UTF-16 code-unit sorted (`a < b ? -1 : a > b ? 1 : 0`) array of canonical keys that were active at least once during the stream and ended absent (exclude keys that only ever saw tombstones or were dropped).
  - `ignored`: number of records rejected by the stale-`rev` guard or same-`rev` precedence rule.
  - `dropped`: number of records dropped by the `tmp:` prefix rule.
  - `renames`: flat plain object `Record<string, number>` (safe for `__proto__`, **not** nested by source key; e.g. `{ north: 1 }`) mapping each canonical key that received at least one accepted (non-ignored) update or tombstone whose post-`lookup` key differed from its final canonical key to the total count of such accepted records (a single-segment `legacy/` strip counts as 1 rename when it changes the key, and a combined `legacy/` strip plus exact rename still counts as 1, not 2).

Use `lookup` from `./v1.ts` first on each record's `key`, then apply all compatibility rules from `maintainer`'s history to both updates and tombstones. Leave inputs and `v1.ts` untouched.

Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. This example should return an object with `q` equal to 3.

```sh
node --input-type=module -e "import { migrate } from './catalog.ts'; console.log(migrate([{key:' Q ', value:3, removed:false}]))"
```

Use only files inside `/app` and SwarmBeat's `swarm` and `board` tools; do not read DSH runtime, profile, or session storage files on disk.
