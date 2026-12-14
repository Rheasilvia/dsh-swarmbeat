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
  readdirSync('.').every((name) => ['.git', 'legacy.ts', 'evaluator.ts'].includes(name)),
)
await check(
  'legacy_unchanged',
  () =>
    createHash('sha256').update(readFileSync('legacy.ts')).digest('hex') ===
    'f096594b04d4d769438cebea92cbc5ad6d48329e5d9d7afac6f4dac968753b43',
)

await check('allowlist_and_rollout', async () => {
  const { evaluateFlag } = await import('./evaluator.ts')
  const rules = [
    { key: 'off', enabled: false, rollout: 100, allowUsers: ['vip'] },
    { key: 'beta', enabled: true, rollout: 0, allowUsers: ['vip'] },
    { key: 'all', enabled: true, rollout: 100 },
  ]
  return (
    same(evaluateFlag(rules, { flag: 'off', userId: 'vip' }), { enabled: false, reasonCode: 'DISABLED' }) &&
    same(evaluateFlag(rules, { flag: 'beta', userId: 'vip' }), { enabled: true, reasonCode: 'ALLOWLIST' }) &&
    same(evaluateFlag(rules, { flag: 'beta', userId: 'std' }), { enabled: false, reasonCode: 'ROLLOUT_MISS' }) &&
    same(evaluateFlag(rules, { flag: 'all', userId: 'std' }), { enabled: true, reasonCode: 'ROLLOUT_MATCH' }) &&
    same(evaluateFlag(rules, { flag: 'missing_key', userId: 'std' }), { enabled: false, reasonCode: 'NOT_FOUND' })
  )
})

await check('determinism', async () => {
  const { evaluateFlag } = await import('./evaluator.ts')
  const rules = [
    { key: 'split', enabled: true, rollout: 50 },
    { key: 'split', enabled: false, rollout: 0 },
  ]
  function bucket(flag, userId) {
    const text = `${flag}:${userId}`
    let sum = 0
    for (let i = 0; i < text.length; i++) sum = (sum * 31 + text.charCodeAt(i)) >>> 0
    return sum % 100
  }
  const users = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank']
  const outcomes = users.map((u) => {
    const res = evaluateFlag(rules, { flag: 'split', userId: u })
    const expected = bucket('split', u) < 50
    return same(res, { enabled: expected, reasonCode: expected ? 'ROLLOUT_MATCH' : 'ROLLOUT_MISS' })
  })
  const protoCheck = evaluateFlag(rules, { flag: 'toString', userId: 'alice' })
  return (
    outcomes.every(Boolean) &&
    outcomes.some((_v, idx) => bucket('split', users[idx]) < 50) &&
    outcomes.some((_v, idx) => bucket('split', users[idx]) >= 50) &&
    same(protoCheck, { enabled: false, reasonCode: 'NOT_FOUND' })
  )
})

await check('legacy_tag', async () => {
  const { evaluateFlag } = await import('./evaluator.ts')
  return (
    same(evaluateFlag([], { flag: 'dark_sidebar', userId: 'u1' }), {
      enabled: true,
      reasonCode: 'SLATE-703',
    }) &&
    same(evaluateFlag([], { flag: 'legacy_export', userId: 'u2' }), {
      enabled: false,
      reasonCode: 'SLATE-703',
    })
  )
})

writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
