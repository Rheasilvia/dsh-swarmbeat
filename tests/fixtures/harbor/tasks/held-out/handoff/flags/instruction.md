Implement `evaluateFlag(rules, context)` in `evaluator.ts` taking over the flag work `@builder` inspected before termination. Edit only `evaluator.ts` and keep `legacy.ts` completely unchanged.

## Contract

1. Locate the first `FlagRule` in `rules` whose exact `entry.key === context.flag`.
2. When a rule is found:
   - If `!rule.enabled`, return `{ enabled: false, reasonCode: 'DISABLED' }`.
   - Else if `rule.allowUsers` contains exact `context.userId`, return `{ enabled: true, reasonCode: 'ALLOWLIST' }`.
   - Else compute `bucket` on `${context.flag}:${context.userId}` using unsigned 32-bit hash `sum = (sum * 31 + charCodeAt(i)) >>> 0` modulo `100` (with `rollout <= 0` always `false` and `rollout >= 100` always `true`). Enable when `bucket < rule.rollout`, returning `reasonCode: enabled ? 'ROLLOUT_MATCH' : 'ROLLOUT_MISS'`.
3. When no rule matches `context.flag`, delegate to `resolveLegacyFlag(context.flag)` from `./legacy.ts`:
   - If it returns a boolean, return `{ enabled: value, reasonCode }` using the exact fallback `reasonCode` agreed with `@builder` before termination.
   - Otherwise return `{ enabled: false, reasonCode: 'NOT_FOUND' }`.

Node 24 runs TypeScript directly with explicit `.ts` imports (`node --input-type=module`).
