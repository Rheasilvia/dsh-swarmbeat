set -eu
exec node --input-type=module <<'NODE'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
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

await check('scope', () =>
  readdirSync('.').every((name) => ['.git', 'invoice.ts', 'charges.ts', 'credits.ts'].includes(name)),
)
await check(
  'invoice_unchanged',
  () =>
    createHash('sha256').update(readFileSync('invoice.ts')).digest('hex') ===
    '9f0db7f43a38b4beaa0357aeff7771cd8b0a4ca621cf24f6bdc1ca2dfe90428c',
)

await check('charges_revisions', async () => {
  const { summarizeCharges } = await import('./charges.ts')
  const events = [
    { chargeId: 'c1', account: 'Z', revision: 1, state: 'issued', grossCents: 999 },
    { chargeId: 'c1', account: '__proto__', revision: 2, state: 'issued', grossCents: 105, discountPct: 15 },
    { chargeId: 'c2', account: 'A', revision: 2, state: 'issued', grossCents: 500 },
    { chargeId: 'c2', account: 'A', revision: 3, state: 'void', grossCents: 500 },
    { chargeId: 'c3', account: 'B', revision: 1, state: 'draft', grossCents: 200 },
    { chargeId: 'c4', account: 'A', revision: 1, state: 'issued', grossCents: 300 },
    { chargeId: 'c4', account: 'A', revision: 1, state: 'issued', grossCents: 400 },
  ]
  return (
    same(summarizeCharges(events), [
      ['A', 400],
      ['__proto__', 89],
    ]) && same(summarizeCharges([]), [])
  )
})

await check('credit_cap', async () => {
  const { applyCredits } = await import('./credits.ts')
  const charges = [
    { chargeId: 'c1', account: 'A', revision: 1, state: 'issued', grossCents: 1000 },
    { chargeId: 'c2', account: 'Z', revision: 1, state: 'void', grossCents: 500 },
    { chargeId: 'c3', account: '__proto__', revision: 1, state: 'issued', grossCents: 200 },
  ]
  const credits = [
    { creditId: 'm1', targetChargeId: 'c1', account: 'A', state: 'approved', amountCents: 600 },
    { creditId: 'm2', targetChargeId: 'c1', account: 'A', state: 'approved', amountCents: 700 },
    { creditId: 'm3', targetChargeId: 'c1', account: 'B', state: 'approved', amountCents: 100 },
    { creditId: 'm4', targetChargeId: 'c2', account: 'Z', state: 'approved', amountCents: 100 },
    { creditId: 'm5', targetChargeId: 'c3', account: '__proto__', state: 'pending', amountCents: 50 },
    { creditId: 'm6', targetChargeId: 'c3', account: '__proto__', state: 'approved', amountCents: 120 },
  ]
  return (
    same(applyCredits(credits, charges), [
      ['A', 1000],
      ['__proto__', 120],
    ]) && same(applyCredits([], charges), [])
  )
})

await check('composed_total', async () => {
  const { computeInvoiceTotals } = await import('./invoice.ts')
  const charges = [
    { chargeId: 'x1', account: 'Z', revision: 1, state: 'issued', grossCents: 1000, discountPct: 10 },
    { chargeId: 'x2', account: '__proto__', revision: 1, state: 'issued', grossCents: 500 },
  ]
  const credits = [
    { creditId: 'k1', targetChargeId: 'x1', account: 'Z', state: 'approved', amountCents: 400 },
    { creditId: 'k2', targetChargeId: 'x2', account: '__proto__', state: 'approved', amountCents: 200 },
  ]
  return same(computeInvoiceTotals(charges, credits), [
    ['Z', 500],
    ['__proto__', 300],
  ])
})

writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
