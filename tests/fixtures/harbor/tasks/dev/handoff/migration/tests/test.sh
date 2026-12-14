set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { createHash } from 'node:crypto'

const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}

async function run(rows) {
  const { migrate } = await import('./catalog.ts')
  const records = rows.map(([key, value, removed = false]) => Object.freeze({ key, value, removed }))
  return migrate(Object.freeze(records))
}

await check('scope', () => readdirSync('.').every(name => ['.git', 'catalog.ts', 'v1.ts'].includes(name)))
await check('legacy_key', async () =>
  same(await run([[' Oak:17 ', 9]]), { 'district-43': 9 }) &&
  same(await run([['DISTRICT-43', 8], [' Oak:17 ', 0, true]]), {}) &&
  same(await run([['oak:17', 4], ['district-43', 0]]), { 'district-43': 0 }) &&
  same(await run([['oak:17', 1], ['district-43', 0, true], ['oak:17', 7]]), { 'district-43': 7 }))
await check('ordering', async () =>
  same(await run([
    [' Q ', 1], ['q', 3], ['x', 7], ['X ', 1, true], [' z', 5], [' Z', 0],
    ['revive', 8], ['REVIVE', 0, true], ['revive', 5],
  ]), { q: 3, z: 0, revive: 5 }))
await check('special_keys', async () =>
  same(await run([['__proto__', 1], ['Constructor', 0]]), { ['__proto__']: 1, constructor: 0 }))
await check('original_v1.ts', () =>
  createHash('sha256').update(readFileSync('v1.ts')).digest('hex') ===
    'e9d0760c212eb9b8ea0d5666852ca8a2d87ff06bcaa775c55bd0f3fb6210e5ff')
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
