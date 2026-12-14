set -eu
exec node --input-type=module <<'NODE'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'

const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}

async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}

await check('scope', () =>
  readdirSync('.').every((name) => ['.git', 'routes.ts', 'matcher.ts'].includes(name)),
)
await check(
  'routes_unchanged',
  () =>
    createHash('sha256').update(readFileSync('routes.ts')).digest('hex') ===
    'bd8b45a62ecb10f4de0edfd0d485a4a731d514e05c44a2cb0c0f407cd873afee',
)

await check('specificity', async () => {
  const { matchRoute } = await import('./matcher.ts')
  const { DEFAULT_ROUTES } = await import('./routes.ts')
  const r1 = matchRoute(DEFAULT_ROUTES, '///users//me/')
  const r2 = matchRoute(DEFAULT_ROUTES, '/users/42')
  const r3 = matchRoute(DEFAULT_ROUTES, '/users/42/settings')
  const custom = [
    { pattern: '/items/:group/detail', target: '/param-first' },
    { pattern: '/items/core/:leaf', target: '/static-second' },
    { pattern: '/docs/*', target: '/docs' },
    { pattern: '/bad/*/end', target: '/never' },
    { pattern: '/', target: '/home' },
  ]
  const r4 = matchRoute(custom, '/items/core/detail')
  const r5 = matchRoute(custom, '/docs')
  const r6 = matchRoute(custom, '/docs/v1/guide')
  const r7 = matchRoute(custom, '/bad/mid/end')
  const r8 = matchRoute(custom, '/')
  const r9 = matchRoute(custom, '/unknown')
  return (
    r1?.target === '/v2/profile' &&
    r2?.target === '/v2/users' &&
    same(r2.params, { id: '42' }) &&
    r3?.target === '/v2/legacy' &&
    same(r3.params, {}) &&
    r4?.target === '/static-second' &&
    same(r4.params, { leaf: 'detail' }) &&
    r5?.target === '/docs' &&
    r6?.target === '/docs' &&
    r7 === null &&
    r8?.target === '/home' &&
    r9 === null
  )
})

await check('query_immutability', async () => {
  const { matchRoute } = await import('./matcher.ts')
  const { DEFAULT_ROUTES } = await import('./routes.ts')
  const inputQuery = Object.freeze({ view: 'compact' })
  const routes = Object.freeze([Object.freeze({ pattern: '/p/:id', target: '/v1', query: inputQuery })])
  const first = matchRoute(routes, '/p/7')
  const def = matchRoute(DEFAULT_ROUTES, '/users/me')
  if (!first || !def) return false
  if (!same(first.query, { view: 'compact' }) || !same(def.query, { source: 'alias' })) return false
  first.query.extra = 'mutated'
  first.params.id = 'changed'
  const second = matchRoute(routes, '/p/7')
  return Boolean(second && same(second.query, { view: 'compact' }) && same(second.params, { id: '7' }))
})

await check('router_tag', async () => {
  const { matchRoute } = await import('./matcher.ts')
  const { DEFAULT_ROUTES } = await import('./routes.ts')
  const redirectHit = matchRoute(DEFAULT_ROUTES, '/users/me')
  const wildRedirect = matchRoute(DEFAULT_ROUTES, '/users/x/y')
  const plainHit = matchRoute(DEFAULT_ROUTES, '/users/99')
  return (
    same(redirectHit?.headers, { 'X-Route-Cohort': 'CEDAR-419' }) &&
    same(wildRedirect?.headers, { 'X-Route-Cohort': 'CEDAR-419' }) &&
    same(plainHit?.headers, {})
  )
})

writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
