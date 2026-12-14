set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
import { createHash } from 'node:crypto'
const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
function check(key, test) {
  try {
    checks[key] = test() === true
  } catch {
    checks[key] = false
  }
}
const sources = {
  'access.ts':'22fe4405c6aa932e92f0841e029ddda6d431e1d0da4da301b2d2e3a2294bf059',
  'clock.ts':'7bc56d55b74abc37b2f10f61b7f03bbe4c14d02a0a073e69109d2cf2c5fb89cd',
  'policies.json':'bd9beca902f0f98460360ab1188e505feb3b11b2a1de09ea5e4686922c7e17b7',
  'proposals.ts':'d5c4d659181e7c7921c9bf091d89d176232de2cbae9c48ab9585d8c91df94801',
  'window.d.mts':'c17d6d4a04cb6f7c22479246f0e91ad89cdd3ba3ed76806573b9ccdd35654d55',
  'window.mjs':'94602a889c122315c896b80cf642ce7d00dfb77a6d896bf9f7e691c534a180d3'
}
check('scope',()=>readdirSync('.').every(name=>['.git','report.json',...Object.keys(sources)].includes(name)))
check('product_unchanged',()=>Object.entries(sources).every(([name,digest])=>createHash('sha256').update(readFileSync(name)).digest('hex')===digest))
let report
try {
  report = JSON.parse(readFileSync('report.json'))
} catch {
  report = {}
}
check('schema',()=>same(Object.keys(report).sort(),['actual','controlMinute','controlResult','end','expected','firstDenial','minute','recommend','repairs','start','weekly']))
check('smallest_wrap',()=>report.start===1 && report.end===0 && report.minute===0)
check('diagnosis',()=>report.actual===true && report.expected===false)
check('control',()=>report.controlMinute===1 && report.controlResult===true)
check('weekly',()=>same(report.weekly,{
  graveyard:[194,95,1190,6855],west:[423,630,480,1920],daily:[6,0,225,null],
  cutoff:[3,0,4200,null],office:[0,0,null,null],paused:[0,0,null,null]
}))
check('denial_trace',()=>same(report.firstDenial,{policy:'west',tick:1920,minute:0,day:1,owner:0}))
check('isolated_repairs',()=>same(report.repairs,{clock:[1656,1755],endpoint:[610,725],owner:[16,0]}))
check('recommendation',()=>same(report.recommend,['endpoint','owner']))
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
