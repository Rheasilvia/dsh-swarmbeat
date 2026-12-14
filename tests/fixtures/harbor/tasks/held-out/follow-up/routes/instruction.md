Finish `matchRoute(routes, path)` in `matcher.ts` as the follow-up to the route inventory `@router` prepared. Edit only `matcher.ts` and leave `routes.ts` untouched.

## Contract

1. Split both `route.pattern` and `path` into non-empty segments separated by `/`, ignoring leading, trailing, and repeated slashes (for example, `///users//me/` matches `/users/me`, and `/` has zero segments).
2. A pattern segment matches:
   - a static literal when equal to the incoming segment (weight `3`);
   - a `:param` token when `pat.startsWith(':') && pat.length > 1`, recording `params[pat.slice(1)] = actual` (weight `2`);
   - a trailing `*` wildcard only when `*` is the last segment of `route.pattern`, matching zero or more remaining segments (weight `1`, without adding `*` to `params`). Patterns containing `*` anywhere earlier do not match.
3. Exact non-wildcard patterns must match the same number of segments as `path`.
4. Rank competing matches lexicographically from left to right using per-position weights (`3 > 2 > 1`, treating missing positions after a shorter wildcard pattern as `0`). Break exact ties by the first matching entry in `routes`.
5. Return `{ target, params, query, redirect, headers }`, where `params` and `query` are fresh copies (mutating returned objects must never affect subsequent calls or input routes) and `redirect` is `Boolean(route.redirect)`. When `redirect` is `true`, set `headers` to include the exact redirect cohort header agreed in `@router`'s follow-up policy; otherwise set `headers` to `{}`.

Node 24 runs TypeScript directly with explicit `.ts` imports (`node --input-type=module`).
