set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'
const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}
await check('scope',()=>readdirSync('.').every(name=>['.git',...["retry.ts"]].includes(name)))
async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}
const call = async (status,attempt,headers={}) => (await import('./retry.ts')).retry(Object.freeze({status,attempt,headers:Object.freeze(headers)}))
await check('latest_limit', async()=> (await call(503,0)).delay===125 && (await call(503,1)).delay===250 && await call(503,2)===null && await call(429,4)===null)
await check('classification', async()=> (await call(null,1)).delay===250 && (await call(429,0)).delay===125 && await call(500,0)===null && await call(200,0)===null && await call(503,-1)===null)
await check('retained_header',async()=>same(await call(429,0,{'X-Route':'old','X-id':'z'}),{delay:125,headers:{'X-Route':'OCHRE-628','X-id':'z'}}) && (await call(503,1)).headers['X-Route']==='OCHRE-628')
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
