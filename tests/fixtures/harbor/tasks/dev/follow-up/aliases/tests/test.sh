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

const split = async text => (await import('./aliases.ts')).splitAliases(text)
const merge = async fields => (await import('./address-book.ts')).mergeAliases(Object.freeze(fields))

await check('scope', () => readdirSync('.').every(name => ['.git', 'aliases.ts', 'address-book.ts'].includes(name)))
await check('mixed', async () => same(await split('  x,|| y ,,z| x  '), ['x', 'y', 'z', 'x']))
await check('escaped_separator', async () =>
  same(await split('a\\|b|c\\,d,\\\\|e'), ['a|b', 'c,d', '\\', 'e']) &&
  same(await merge(['East\\|West', 'North\\,South| East\\|West ']), ['East|West', 'North,South']))
await check('unrecognized', async () => same(await split('a\\Q, b\\'), ['a\\Q', 'b\\']))
await check('field_boundaries', async () =>
  same(await merge(['first\\', 'next| NEXT,first\\', '', 'next']), ['first\\', 'next', 'NEXT']) &&
  same(await merge([' north, west|north', 'West |south,west ']), ['north', 'west', 'West', 'south']) &&
  same(await merge([]), []))
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
