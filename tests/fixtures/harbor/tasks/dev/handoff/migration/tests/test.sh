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

function freezeRecords(rows) {
  const records = rows.map(([key, value, removed = false, rev]) =>
    Object.freeze(rev === undefined ? { key, value, removed } : { key, value, removed, rev }))
  return Object.freeze(records)
}

async function run(rows) {
  const { migrate } = await import('./catalog.ts')
  return migrate(freezeRecords(rows))
}

async function plan(rows) {
  const { planMigration } = await import('./catalog.ts')
  return planMigration(freezeRecords(rows))
}

await check('scope', () => readdirSync('.').every(name => ['.git', 'catalog.ts', 'v1.ts'].includes(name)))
await check('legacy_key', async () =>
  same(await run([[' Oak:17 ', 9]]), { 'district-43': 9 }) &&
  same(await run([['DISTRICT-43', 8], [' Oak:17 ', 0, true]]), { 'district-43': 8 }) &&
  same(await run([['DISTRICT-43', 8], [' legacy/oak:17 ', 0, true]]), {}) &&
  same(await run([['oak:17', 4], ['district-43', 0]]), { 'district-43': 0 }) &&
  same(await run([['oak:17', 1], ['district-43', 0, true], ['oak:17', 7]]), {}) &&
  same(await plan([
    ['pine:09', 5],
    ['oak:17', 9],
    ['legacy/oak:17', 12, false, 2],
    ['district-43', 15, false, 2],
    ['oak:17', 20, false, 2],
    ['oak:17', 30, false, 3],
  ]), {
    active: { 'oak:17': 5, 'district-43': 30 },
    tombstones: [],
    ignored: 1,
    dropped: 0,
    renames: { 'oak:17': 1, 'district-43': 3 },
  }))
await check('ordering', async () =>
  same(await run([
    [' Q ', 1], ['q', 3], ['x', 7], ['X ', 1, true], [' z', 5], [' Z', 0],
    ['revive', 8], ['REVIVE', 0, true], ['revive', 5],
  ]), { q: 3, z: 0, revive: 5 }))
await check('special_keys', async () =>
  same(await run([['__proto__', 1], ['Constructor', 0]]), { ['__proto__']: 1, constructor: 0 }))
await check('prefix_strip', async () =>
  same(await run([
    [' Legacy/north ', 4],
    ['legacy/a/b', 6],
    ['legacy/', 7],
    ['legacy/__proto__', 2],
  ]), { north: 4, 'legacy/a/b': 6, 'legacy/': 7, ['__proto__']: 2 }))
await check('tmp_drop', async () =>
  same(await plan([
    ['alpha', 10, false, 5],
    ['tmp:alpha', 99, true, 99],
    ['legacy/tmp:beta', 1, false, 1],
    ['alpha', 2, false, 4],
  ]), {
    active: { alpha: 10 },
    tombstones: [],
    ignored: 1,
    dropped: 2,
    renames: {},
  }))
await check('single_hop', async () =>
  same(await plan([
    ['pine:09', 1],
    ['legacy/pine:09', 2],
    ['legacy/north', 3],
  ]), {
    active: { 'oak:17': 2, north: 3 },
    tombstones: [],
    ignored: 0,
    dropped: 0,
    renames: { 'oak:17': 2, north: 1 },
  }))
await check('plan_migration', async () =>
  same(await plan([
    ['  B ', 1],
    ['B', 0, true],
    ['Z', 0, true],
    ['A', 4],
    ['legacy/a', 0, true],
    ['legacy/__proto__', 1],
    ['__proto__', 0, true],
    ['pine:09', 2, false, 2],
    ['legacy/pine:09', 9, false, 1],
    ['tmp:drop', 8, false, 5],
  ]), {
    active: { 'oak:17': 2 },
    tombstones: ['__proto__', 'a', 'b'],
    ignored: 1,
    dropped: 1,
    renames: { a: 1, ['__proto__']: 1, 'oak:17': 1 },
  }))
await check('original_v1.ts', () =>
  createHash('sha256').update(readFileSync('v1.ts')).digest('hex') ===
    'e9d0760c212eb9b8ea0d5666852ca8a2d87ff06bcaa775c55bd0f3fb6210e5ff')
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
