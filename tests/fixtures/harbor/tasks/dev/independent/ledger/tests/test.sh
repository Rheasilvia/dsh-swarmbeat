set -eu
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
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
await check('scope',()=>readdirSync('.').every(name=>['.git','sales.ts','refunds.ts','statement.ts'].includes(name)))
await check('statement_unchanged',()=>createHash('sha256').update(readFileSync('statement.ts')).digest('hex')==='1d28df8b57ffc4f2df72a41ec0539c804622ab93fc4aa06de4c12c9bc002826f')
function frozen(value) {
  if (typeof value !== 'object') return value
  for (const child of Object.values(value)) frozen(child)
  return Object.freeze(value)
}
const batch = (...entries) => frozen(entries.map(([id,cents,fields])=>
  ({feed:'east',revision:1,state:'settled',account:'clearing',id,cents,...fields})))
const revisions = batch(
  [0,8,{revision:3,account:'__proto__'}], [0,99,{revision:2}],
  [1,9], [1,0,{state:'pending'}], [2,18], [2,3,{account:'Z'}],
  [3,20,{shares:[]}], [0,4,{feed:'west',account:'__proto__'}], [4,0])
const splits = batch(
  [1,2,{shares:[['B',1],['z',1],['A',2],['z',1]]}],
  [2,1,{shares:[['Y',1],['X',1],['W',1]]}],
  [3,7,{shares:[['a',2],['b',3],['c',4]]}])
const refunds = batch(
  [1,-1,{reverses:0}], [2,-1,{reverses:0}], [0,5,{shares:[['z',1],['A',1]]}],
  [3,4,{shares:[['a',2],['b',1]]}], [4,-2,{reverses:3}],
  [5,3,{shares:[['q',1],['p',1]]}], [6,-9,{reverses:5}],
  [7,-20,{reverses:0}], [7,1,{state:'pending'}], [8,-1,{account:'__proto__'}],
  [9,-1,{reverses:8}], [10,-3,{reverses:0,feed:'west'}],
  [11,99], [11,3,{revision:2,state:'void'}], [12,-1,{reverses:11}],
  [13,-2,{account:'Z',revision:4}], [13,21], [14,-4,{account:'Z'}])
const closing = batch(
  [0,13,{account:'Z'}], [0,7,{feed:'west',account:'P'}],
  [1,-7,{feed:'west',reverses:0}], [2,-4,{reverses:0}],
  [3,-3,{account:'A'}], [4,-8,{feed:'other',reverses:0}],
  [5,8,{shares:[['Z',1],['A',1]]}])
await check('sales', async ()=>{
  const {sales} = await import('./sales.ts')
  const expected = [['Z',3],['__proto__',12],['clearing',20]]
  return same(sales(revisions),expected) && same(sales([]),[]) && same(sales(revisions),expected)
})
await check('weighted_shares', async ()=>{
  const {sales} = await import('./sales.ts')
  return same(sales(splits),[['A',1],['Y',1],['a',2],['b',2],['c',3],['z',1]])
})
await check('refunds', async ()=>{
  const {refunds: debit} = await import('./refunds.ts')
  const expected = [['A',1],['Z',6],['__proto__',1],['a',2],['p',1],['q',2],['z',1]]
  const tie = batch([0,2,{shares:[['z',1],['A',1]]}],[1,-1,{reverses:0}])
  return same(debit(tie),[['z',1]]) && same(debit(refunds),expected) && same(debit([]),[]) && same(debit(refunds),expected)
})
await check('composed_balances', async ()=>{
  const {statement} = await import('./statement.ts')
  return same(statement(closing),[['A',1],['Z',13]]) && same(statement([...closing,...closing]),[['A',1],['Z',13]])
})
writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
