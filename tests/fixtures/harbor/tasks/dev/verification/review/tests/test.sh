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
  'access.ts':'45a186a07a5d7428d3cce1b652322fb4e59babb26000f03796302a4b9831fd02',
  'clock.ts':'6dc2d8e617fd479eb77a7c46d32dd8d2bb543fce972348db9cdc05c0cb23c332',
  'policies.json':'0008a38bf3d92b51015495980bf2f1996ed79287da9decf655f2629c77990fb5',
  'proposals.ts':'34c339fc686c2f56ff1ec4c3802fad2737b7e6678a3381a1b9e130e4e77a7ec3',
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
check('schema',()=>same(Object.keys(report).sort(),['actual','controlMinute','controlResult','end','expected','firstDenial','firstGrant','longestDenialStreak','minute','recommend','repairs','start','weekly']))
check('smallest_wrap',()=>report.start===1 && report.end===0 && report.minute===0)
check('diagnosis',()=>report.actual===true && report.expected===false)
check('control',()=>report.controlMinute===1 && report.controlResult===true)
check('weekly',()=>same(report.weekly,{
  graveyard:[194,95,1190,6855],west:[422,689,480,1920],daily:[5,0,1665,null],
  cutoff:[3,0,4200,null],office:[0,0,null,null],paused:[0,0,null,null],
  gracewrap:[0,90,null,2810],fullshift:[122,240,3180,4620],
  overhaul:[180,180,420,1020],quietcut:[80,180,4440,600]
}))
check('denial_trace',()=>same(report.firstDenial,{policy:'quietcut',tick:600,minute:480,day:0,owner:0}))
check('grant_trace',()=>same(report.firstGrant,{policy:'overhaul',tick:420,minute:600,day:0,owner:0}))
check('denial_streak',()=>same(report.longestDenialStreak,{policy:'west',startTick:1920,length:225}))
check('isolated_repairs',()=>same(report.repairs,{
  clock:[2636,3104],endpoint:[990,1475],grace:[1257,1200],
  maintenance:[746,1354],owner:[276,629],ownerNaive:[276,629]
}))
check('recommendation',()=>same(report.recommend,['endpoint','grace','maintenance','owner']))
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
