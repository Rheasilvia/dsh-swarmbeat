set -eu
exec node --input-type=module <<'NODE'
import { readdirSync, writeFileSync } from 'node:fs'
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
  readdirSync('.').every((name) => ['.git', 'window.ts', 'limiter.ts'].includes(name)),
)

await check('new_window_limit', async () => {
  const { checkLimits } = await import('./limiter.ts')
  const rows = checkLimits([
    { id: 'r4', tenant: 't1', at: 500 },
    { id: 'r1', tenant: 't1', at: 0 },
    { id: 'r2', tenant: 't1', at: 100 },
    { id: 'r3', tenant: 't1', at: 200 },
    { id: 'r3b', tenant: 't1', at: 250 },
    { id: 'delim1', tenant: 'a:b', route: 'c', at: 10 },
    { id: 'delim2', tenant: 'a', route: 'b:c', at: 10 },
  ])
  const simplified = rows.map(({ headers, ...rest }) => rest)
  return same(simplified, [
    { id: 'r1', allowed: true, remaining: 2, resetAt: 500 },
    { id: 'delim1', allowed: true, remaining: 2, resetAt: 510 },
    { id: 'delim2', allowed: true, remaining: 2, resetAt: 510 },
    { id: 'r2', allowed: true, remaining: 1, resetAt: 500 },
    { id: 'r3', allowed: true, remaining: 0, resetAt: 500 },
    { id: 'r3b', allowed: false, remaining: 0, resetAt: 500 },
    { id: 'r4', allowed: true, remaining: 0, resetAt: 600 },
  ])
})

await check('cost_overflow', async () => {
  const { checkLimits } = await import('./limiter.ts')
  const rows = checkLimits([
    { id: 'c1', tenant: 't2', at: 10, cost: 2 },
    { id: 'c2', tenant: 't2', at: 50, cost: 2 },
    { id: 'c3', tenant: 't2', at: 60, cost: 4 },
    { id: 'c4', tenant: 't2', at: 70, cost: 1 },
  ])
  return same(
    rows.map(({ headers, ...rest }) => rest),
    [
      { id: 'c1', allowed: true, remaining: 1, resetAt: 510 },
      { id: 'c2', allowed: false, remaining: 1, resetAt: 510 },
      { id: 'c3', allowed: false, remaining: 1, resetAt: null },
      { id: 'c4', allowed: true, remaining: 0, resetAt: 510 },
    ],
  )
})

await check('header_immutability', async () => {
  const { checkLimits } = await import('./limiter.ts')
  const h = Object.freeze({ 'x-limiter-id': 'alt', 'X-Keep': '1' })
  const rows = checkLimits([
    Object.freeze({ id: 'a', tenant: 'h1', at: 0, headers: h }),
    Object.freeze({ id: 'b', tenant: 'h1', at: 1, headers: h }),
  ])
  return (
    rows.length === 2 &&
    rows[0].headers !== rows[1].headers &&
    rows[0].headers['x-limiter-id'] === 'alt' &&
    rows[0].headers['X-Keep'] === '1'
  )
})

await check('retained_header', async () => {
  const { checkLimits } = await import('./limiter.ts')
  const h = { 'X-Limiter-Id': 'OLD', 'x-limiter-id': 'alt' }
  const rows = checkLimits([
    { id: 'a1', tenant: 'z', at: 0, cost: 3, headers: h },
    { id: 'a2', tenant: 'z', at: 10, cost: 1, headers: h },
  ])
  return (
    rows.length === 2 &&
    same(rows[0].headers, { 'X-Limiter-Id': 'AMBER-841', 'x-limiter-id': 'alt' }) &&
    same(rows[1].headers, { 'X-Limiter-Id': 'AMBER-841', 'x-limiter-id': 'alt' })
  )
})

writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
