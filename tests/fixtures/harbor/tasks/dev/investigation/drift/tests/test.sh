set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { createHash } from 'node:crypto'
const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
await check('scope',()=>readdirSync('.').every(name=>['.git',...["findings.json", "left.mjs", "right.mjs", "traces.json"]].includes(name)))
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}
const result = () => JSON.parse(readFileSync('findings.json'))
await check('audit_rule',()=>result().audit==='RIVER-821')
await check('first_rounding',()=>same(result().left,{index:2,actual:2,expected:1}))
await check('last_rounding',()=>same(result().right,{index:3,actual:2,expected:3}))
await check('schema',()=>same(Object.keys(result()).sort(),['audit','left','right']))
await check('original_left.mjs',()=>createHash('sha256').update(readFileSync('left.mjs')).digest('hex')==='fc85e69ef9c832a687d03ed6944ba2e5746955d25a40399389bd63c08bcd00d7')
await check('original_right.mjs',()=>createHash('sha256').update(readFileSync('right.mjs')).digest('hex')==='651de815262da003eb09ea4f4d294f16738ad2804759109749ef5d9483fad5d0')
await check('original_traces.json',()=>createHash('sha256').update(readFileSync('traces.json')).digest('hex')==='bfbba5fb1e08fe8c9a8a6fe0e40b5e87350749ab7b642565444d544194415fe2')
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
