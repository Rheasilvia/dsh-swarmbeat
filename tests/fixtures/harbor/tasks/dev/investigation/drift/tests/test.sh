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
  'batches.ts':'5b402f6d3f0dd884eeb30ba6cdbf971732eeb050a4c3c57f587898ecfb0e8484',
  'left.mjs':'a13514bed05340a68d00b2a8a1038afe04dabb7e5515b7c8d91286a2e54fc96a',
  'replay.mjs':'fbd94f32ad728c97558cb4528955988beb63a2f9a62870dc14ad5185673d5082',
  'right.mjs':'541ad84edaa93c57cb1b4c6fcf87b2bde86ff0379fdca3be8c8c21df56c85011',
  'traces.json':'574f6c342429b5579dd6cece6cc28d95a867bacfd5fa7ed4be63193108ec3790'
}
check('scope',()=>readdirSync('.').every(name=>['.git','findings.json',...Object.keys(sources)].includes(name)))
for (const [name,digest] of Object.entries(sources)) {
  check('original_'+name,()=>createHash('sha256').update(readFileSync(name)).digest('hex')===digest)
}
let result
try {
  result = JSON.parse(readFileSync('findings.json'))
} catch {
  result = {}
}
check('schema',()=>same(Object.keys(result).sort(),['audit','left','right','shared']) &&
  [result.left,result.right].every(branch=>same(Object.keys(branch).sort(),['cause','control','delta','failures','first'])))
check('audit_rule',()=>result.audit==='RIVER-821')
check('left_cause',()=>result.left.cause==='per-row')
check('right_cause',()=>result.right.cause==='per-leg')
check('first_rounding',()=>same(result.left.first,{batch:'B',indices:[2,7],gross:8,refund:0,actual:2,expected:1}))
check('last_rounding',()=>same(result.right.first,{batch:'D',indices:[1,20],gross:38,refund:11,actual:4,expected:3}))
check('left_impact',()=>same(result.left.failures,['B','G','E','T','J']) && result.left.delta===-1)
check('right_impact',()=>same(result.right.failures,['D','A','E','Z']) && result.right.delta===0)
check('controls',()=>result.left.control==='D' && result.right.control==='B')
check('shared_drift',()=>same(result.shared,[{batch:'E',indices:[6,16],gross:11,refund:5,actual:0,expected:1}]))
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
