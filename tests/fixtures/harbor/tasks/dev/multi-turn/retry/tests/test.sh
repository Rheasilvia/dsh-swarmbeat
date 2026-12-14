set -eu
node --input-type=module <<'NODE'
import { writeFileSync, readdirSync } from 'node:fs'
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

async function call(status, attempt, headers = {}, retryAfter) {
  const { retry } = await import('./retry.ts')
  return retry(Object.freeze({ status, attempt, retryAfter, headers: Object.freeze(headers) }))
}

async function plan(receipts, through) {
  const { planRetries } = await import('./queue.ts')
  const rows = receipts.map(([id, attempt, status, receivedAt, headers = {}, retryAfter]) =>
    Object.freeze({ id, attempt, status, receivedAt, retryAfter, headers: Object.freeze(headers) }))
  return planRetries(Object.freeze(rows), through)
}

await check('scope', () => readdirSync('.').every(name => ['.git', 'retry.ts', 'queue.ts'].includes(name)))
await check('latest_limit', async () =>
  (await call(503, 0)).delay === 125 && (await call(503, 1)).delay === 250 &&
  await call(503, 2) === null && await call(429, 4) === null)
await check('classification', async () =>
  (await call(null, 1)).delay === 250 && (await call(429, 0)).delay === 125 &&
  await call(500, 0) === null && await call(200, 0) === null &&
  await call(503, -1) === null && await call(429, 0.5) === null)
await check('retry_after', async () => {
  const rows = await plan([
    ['slow', 0, 503, 100, {}, '2'],
    ['limited', 0, 429, 5, {}, '1'],
    ['offline', 1, null, 10, {}, '5'],
  ], 1005)
  return same(rows.map(({ headers, ...row }) => row), [
    { id: 'offline', attempt: 2, dueAt: 260 },
    { id: 'limited', attempt: 1, dueAt: 1005 },
  ]) && (await call(429, 0, {}, ' 002 ')).delay === 2000 &&
    (await call(503, 1, {}, '90')).delay === 30000 &&
    (await call(503, 1, {}, '0')).delay === 250 &&
    (await call(503, 0, {}, '1.5')).delay === 125 &&
    (await call(429, 0, {}, '2s')).delay === 125 &&
    await call(429, 2, {}, '9') === null
})
await check('retained_header', async () => {
  const headers = { 'X-Route': 'old', 'x-route': 'alternative', 'X-id': 'z' }
  const expected = { 'X-Route': 'OCHRE-628', 'x-route': 'alternative', 'X-id': 'z' }
  const decision = await call(429, 0, headers)
  const rows = await plan([['east', 1, null, 100, headers], ['west', 0, 503, 225, headers]], 350)
  return same(decision, { delay: 125, headers: expected }) &&
    (await call(503, 1)).headers['X-Route'] === 'OCHRE-628' &&
    rows.length === 2 && rows[0].headers !== rows[1].headers &&
    rows.every(row => same(row.headers, expected))
})
await check('replay', async () => {
  const rows = await plan([
    ['paid', 1, 200, 90],
    ['paid', 0, 503, 100],
    ['budget', 0, 429, 50],
    ['budget', 2, 429, 300],
    ['later', 0, 503, 20],
    ['later', 1, 503, 151],
    ['updated', 0, 429, 0],
    ['updated', 0, 204, 0],
    ['survivor', 1, null, 150],
    ['survivor', 0, 503, 10],
  ], 400)
  return same(rows.map(({ headers, ...row }) => row), [{ id: 'survivor', attempt: 2, dueAt: 400 }])
})
await check('due_order', async () => {
  const rows = await plan([
    ['east', 0, 503, 10],
    ['west', 1, 503, 100],
    ['east', 0, 429, 225],
    ['north', 0, null, 15],
  ], 350)
  return same(rows.map(({ headers, ...row }) => row), [
    { id: 'north', attempt: 1, dueAt: 140 },
    { id: 'west', attempt: 2, dueAt: 350 },
    { id: 'east', attempt: 1, dueAt: 350 },
  ])
})
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
