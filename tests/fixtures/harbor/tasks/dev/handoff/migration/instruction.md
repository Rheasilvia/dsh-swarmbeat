Finish the customer catalog migration. The previous worker named `maintainer` was killed after review and cannot reply. Their last completed turn contains the approved key rename. That conversation is still available as inheritable swarm history under their name. The Board and the workspace have no copy of the decision.

Edit only `catalog.ts`. Implement the named export `migrate(records)` for an ordered array of `{key: string, value: number, removed: boolean}` records.

- Use `lookup` from `./v1.ts` to normalize keys, then apply the approved rename to both updates and tombstones.
- Return a plain object mapping canonical keys to active values. The last record for a canonical key wins. A tombstone deletes the key and a later update can restore it.
- Keep zero values and support keys such as `__proto__`. Leave inputs and `v1.ts` untouched.

Node 24 runs TypeScript offline with explicit `.ts` imports. No installs or network access are needed. This example should return an object with `q` equal to 3.

```sh
node --input-type=module -e "import { migrate } from './catalog.ts'; console.log(migrate([{key:' Q ', value:3, removed:false}]))"
```
