set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
await check('scope',()=>readdirSync('.').every(name=>['.git',...["aliases.ts"]].includes(name)))
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}
const split=async text=>(await import('./aliases.ts')).splitAliases(text)
await check('mixed',async()=>same(await split('  x,|| y ,,z| '),['x','y','z']))
await check('escaped_separator',async()=>same(await split('a\\|b|c\\,d,\\\\|e'),['a|b','c,d','\\','e']))
await check('unrecognized',async()=>same(await split('a\\Q, b\\'),['a\\Q','b\\']))
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
