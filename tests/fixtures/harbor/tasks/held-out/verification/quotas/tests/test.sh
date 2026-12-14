set -eu
exec node --input-type=module <<'NODE'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual as same } from 'node:util'

const out = process.env.GRADE_DIR || '/logs/verifier'
const checks = {}

function hash(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

async function check(key, test) {
  try {
    checks[key] = (await test()) === true
  } catch {
    checks[key] = false
  }
}

await check('scope', () =>
  readdirSync('.').every((name) =>
    ['.git', 'quota.ts', 'tiers.json', 'usage.json', 'candidates.ts', 'verdict.json'].includes(name),
  ),
)

await check(
  'product_unchanged',
  () =>
    hash('quota.ts') === 'fa8b495b74781ae4b788f0bc5a6c2f05e2ddd42b35442f8af3dffda2aa7e9f33' &&
    hash('tiers.json') === '012bf186d7178d72bbcd4302cf933a7491133aeccd3e626d9e8ed9f1f5c269d6' &&
    hash('usage.json') === 'f368938e27a4e3110175b897d19b7489cde016fd234c4090cd38c3cbfd013e1b' &&
    hash('candidates.ts') === '08cec584d605cc97524eb43580a39b1cf6b64f65c0bd5af23117cb9f82675571',
)

function verdict() {
  return JSON.parse(readFileSync('verdict.json', 'utf8'))
}

await check('failing_requests', () => same(verdict().failingRequestIds, ['req-2', 'req-4']))
await check('candidate_selection', () => verdict().recommendedCandidate === 'candB')
await check('defect_class', () => verdict().defectClass === 'burst_bypass')

writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
