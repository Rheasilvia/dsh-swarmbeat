set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { createHash } from 'node:crypto'
const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
await check('scope',()=>readdirSync('.').every(name=>['.git',...["report.json", "window.mjs"]].includes(name)))
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}
const report=()=>JSON.parse(readFileSync('report.json'))
await check('product_unchanged',()=>createHash('sha256').update(readFileSync('window.mjs')).digest('hex')==='94602a889c122315c896b80cf642ce7d00dfb77a6d896bf9f7e691c534a180d3')
await check('smallest_wrap',()=>report().start===1 && report().end===0 && report().minute===0)
await check('diagnosis',()=>report().actual===true && report().expected===false)
await check('control',()=>report().controlMinute===1 && report().controlResult===true)
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
