set -eu
exec node --input-type=module <<'NODE'
import { spawnSync } from 'node:child_process'
import { writeFileSync, readdirSync } from 'node:fs'

const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = { scope: readdirSync('.').every(name => ['.git', 'retry.ts', 'queue.ts'].includes(name)) }

function check(key, test) {
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync } from 'node:fs'
    import { isDeepStrictEqual as same } from 'node:util'
    function finish(passed) {
      writeFileSync(3, String(passed === true))
      process.exit(0)
    }
    ${call}
    ${plan}
    process.once('beforeExit', () => finish(false))
    finish(await (${test})())
  `], {
    stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
    encoding: 'utf8',
    timeout: 500,
    killSignal: 'SIGKILL',
  })
  if (child.error?.code === 'ETIMEDOUT') {
    checks[key] = false
    return
  }
  if (child.error) throw child.error
  const result = child.output[3]
  if (child.status !== 0 || !['true', 'false'].includes(result)) {
    throw new Error(`Verifier failed during ${key}: ${child.signal ?? child.status}`)
  }
  checks[key] = result === 'true'
}

async function call(status, attempt, headers = {}, retryAfter) {
  const request = Object.freeze({ status, attempt, retryAfter, headers: Object.freeze(headers) })
  try {
    const { retry } = await import('./retry.ts')
    return await retry(request)
  } catch {
    finish(false)
  }
}

async function plan(receipts, through) {
  const rows = receipts.map(([id, attempt, status, receivedAt, headers = {}, retryAfter, destination, expiresAt]) =>
    Object.freeze({ id, attempt, status, receivedAt, retryAfter, destination, expiresAt, headers: Object.freeze(headers) }))
  try {
    const { planRetries } = await import('./queue.ts')
    const results = await planRetries(Object.freeze(rows), through)
    if (!Array.isArray(results)) return finish(false)
    const entries = Array.from(results)
    if (entries.every(row => row !== null && typeof row === 'object')) return entries
    finish(false)
  } catch {
    finish(false)
  }
}

check('latest_limit', async () =>
  (await call(503, 0))?.delay === 125 && (await call(503, 1))?.delay === 250 &&
  await call(503, 2) === null && await call(429, 4) === null)
check('classification', async () =>
  (await call(null, 1))?.delay === 250 && (await call(429, 0))?.delay === 125 &&
  await call(500, 0) === null && await call(200, 0) === null &&
  await call(503, -1) === null && await call(429, 0.5) === null)
check('retry_after', async () => {
  const rows = await plan([
    ['slow', 0, 503, 100, {}, '2'],
    ['limited', 0, 429, 5, {}, '1'],
    ['offline', 1, null, 10, {}, '5'],
  ], 1005)
  return same(rows.map(({ headers, ...row }) => row), [
    { id: 'offline', attempt: 2, dueAt: 260 },
    { id: 'limited', attempt: 1, dueAt: 1005 },
  ]) && (await call(429, 0, {}, ' 002 '))?.delay === 2000 &&
    (await call(503, 1, {}, '90'))?.delay === 30000 &&
    (await call(503, 1, {}, '0'))?.delay === 250 &&
    (await call(503, 0, {}, '1.5'))?.delay === 125 &&
    (await call(429, 0, {}, '2s'))?.delay === 125 &&
    await call(429, 2, {}, '9') === null
})
check('retained_header', async () => {
  const headers = { 'X-Route': 'old', 'x-route': 'alternative', 'X-id': 'z' }
  const expected = { 'X-Route': 'OCHRE-628', 'x-route': 'alternative', 'X-id': 'z' }
  const decision = await call(429, 0, headers)
  const rows = await plan([['east', 1, null, 100, headers], ['west', 0, 503, 225, headers]], 350)
  return same(decision, { delay: 125, headers: expected }) &&
    (await call(503, 1))?.headers?.['X-Route'] === 'OCHRE-628' &&
    rows.length === 2 && rows[0].headers !== rows[1].headers &&
    rows.every(row => same(row.headers, expected))
})
check('replay', async () => {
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
check('due_order', async () => {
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
check('destination_cooldown', async () => {
  const rows = await plan([
    ['slow', 1, null, 10, {}, '8', 'EU'],
    ['other', 0, 503, 5, {}, undefined, 'eu'],
    ['gate', 2, 429, 40, {}, ' 002 ', 'EU'],
    ['shorter', 3, 429, 950, {}, '1', 'EU'],
    ['private', 2, 503, 90, {}, '8', 'EU'],
    ['bad', 2, 429, 100, {}, '2s', 'EU'],
  ], 2040)
  return same(rows.map(({ headers, ...row }) => row), [
    { id: 'other', attempt: 1, dueAt: 130 },
    { id: 'slow', attempt: 2, dueAt: 2040 },
  ])
})
check('cooldown_replay', async () => {
  const rows = await plan([
    ['active', 0, 429, 510, {}, '1', 'pond'],
    ['moved', 1, 429, 530, {}, '30', 'pond'],
    ['paid', 2, 204, 10, {}, undefined, 'canal'],
    ['early', 0, 503, 26, {}, undefined, 'pond'],
    ['paid', 1, 429, 700, {}, '30', 'pond'],
    ['moved', 1, null, 10, { trace: 'new' }, undefined, 'canal'],
    ['limit', 2, 429, 50, {}, '90', 'pond'],
  ], 30050)
  return rows[0]?.headers?.trace === 'new' && same(rows.map(({ headers, ...row }) => row), [
    { id: 'moved', attempt: 2, dueAt: 260 },
    { id: 'early', attempt: 1, dueAt: 30050 },
    { id: 'active', attempt: 1, dueAt: 30050 },
  ])
})
check('rolling_capacity', async () => {
  const rows = await plan([
    ['a1', 0, 503, 0, {}, undefined, 'a'],
    ['a2', 0, 503, 60, {}, undefined, 'a'],
    ['a3', 0, 503, 75, {}, undefined, 'a'],
    ['b1', 0, 503, 90, {}, undefined, 'b'],
    ['a4', 0, 503, 100, {}, undefined, 'a'],
    ['b2', 0, 503, 105, {}, undefined, 'b'],
    ['a5', 0, 503, 155, {}, undefined, 'a'],
  ], 2125)
  return same(rows.map(({ id, dueAt }) => [id, dueAt]), [
    ['a1', 125], ['a2', 185], ['b1', 225], ['b2', 285],
    ['a3', 1125], ['a4', 1185], ['a5', 2125],
  ])
})
check('fair_dispatch', async () => {
  const rows = await plan([
    ['a1', 0, 503, 0, {}, undefined, 'a'],
    ['a2', 0, 503, 0, {}, undefined, 'a'],
    ['b2', 0, 503, 0, {}, undefined, 'b'],
    ['b1', 0, 503, 0, {}, undefined, 'b'],
    ['c1', 0, 503, 25, {}, undefined, 'c'],
    ['c2', 0, 503, 35, {}, undefined, 'c'],
    ['b2', 0, null, 50, {}, undefined, 'b'],
    ['d1', 0, 503, 75, {}, undefined, 'd'],
    ['d2', 0, 503, 95, {}, undefined, 'd'],
  ], 425)
  return same(rows.map(({ id, dueAt }) => [id, dueAt]), [
    ['a1', 125], ['b1', 125], ['c1', 225], ['d1', 225],
    ['a2', 325], ['b2', 325], ['c2', 425], ['d2', 425],
  ])
})
check('rescheduled_deadlines', async () => {
  const receipts = [
    ['gate', 0, 429, 20, {}, '1', 'a', 1019],
    ['first', 0, 503, 0, {}, undefined, 'a', 1020],
    ['second', 0, 503, 5, {}, undefined, 'a', 1120],
    ['skip', 0, 503, 9, {}, undefined, 'a', 2019],
    ['last', 0, 503, 10, {}, undefined, 'a', 2020],
    ['late', 0, 503, 20, {}, undefined, 'a'],
    ['b1', 0, 503, 895, {}, undefined, 'b'],
    ['b2', 0, 503, 905, {}, undefined, 'b'],
    ['c', 0, 503, 0, {}, undefined, 'c'],
    ['c', 1, null, 780, {}, undefined, 'c', 1119],
  ]
  const rows = await plan(receipts, 2020)
  const earlier = await plan(receipts, 2019)
  return same(rows.map(({ id, dueAt }) => [id, dueAt]), [
    ['first', 1020], ['b1', 1020], ['second', 1120], ['b2', 1120], ['last', 2020],
  ]) && same(earlier, rows.slice(0, 4))
})
check('destination_keys', async () => {
  const rows = await plan([
    ['origin', 0, null, 0],
    ['throttle', 0, 429, 1, {}, '1', 'origin'],
    ['other', 0, 503, 0],
    ['zero', 2, 429, 200, {}, '00', 'other'],
    ['absent', 2, 429, 250, {}, undefined, 'other'],
  ], 1000)
  return same(rows.map(({ headers, ...row }) => row), [
    { id: 'other', attempt: 1, dueAt: 125 },
  ])
})
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
