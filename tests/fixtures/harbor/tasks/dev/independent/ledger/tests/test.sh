set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
await check('scope',()=>readdirSync('.').every(name=>['.git',...["refunds.ts", "sales.ts"]].includes(name)))
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}
const events = Object.freeze([[1,'a',12],[1,'a',12,'pending'],[2,'__proto__',11],[3,'Z',4],[4,'a',-7],[5,'a',-8],[6,'Z',-100],[6,'B',-3],[7,'a',0],[8,'Z',5]].map(([id,account,cents,state='settled'])=>Object.freeze({id,account,cents,state})))
for (const [key,expected] of [['sales',[['Z',9],['__proto__',11]]],['refunds',[['B',3],['a',15]]]]) {
  await check(key, async () => {
    const fn = (await import('./'+ key +'.ts'))[key]
    return same(fn(events),expected) && same(fn([]),[]) && same(fn(events),expected)
  })
}
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
