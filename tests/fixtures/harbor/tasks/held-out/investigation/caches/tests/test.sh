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
    ['.git', 'store.ts', 'ttl.ts', 'invalidation.ts', 'events.json', 'diagnosis.json'].includes(name),
  ),
)

await check(
  'workspace_unchanged',
  () =>
    hash('store.ts') === 'c7b345d4cac5beea2b7b0029508772717fd99414ae89c254b614a2cf8cdb2d8e' &&
    hash('ttl.ts') === 'bae716dd04badcc4c34ec2b3628f860d245a889695a02df858d44dfcad210983' &&
    hash('invalidation.ts') === 'cd8159047facf5d9b75322c8015bbf1015d69789140b9f0bca4dd911d4406e65' &&
    hash('events.json') === '18dd5882c9c33f4c7f986f2357ec6f57bcf41b62e7a19ab84f4cd40a62043fa7',
)

function diagnosis() {
  return JSON.parse(readFileSync('diagnosis.json', 'utf8'))
}

await check('divergent_keys', () =>
  same(diagnosis().divergentKeys, ['catalog:top', 'profile:1', 'session:1']),
)

await check(
  'stale_hits',
  () =>
    same(diagnosis().staleHits, [
      { atMs: 4200, key: 'catalog:top' },
      { atMs: 5000, key: 'profile:1' },
    ]) && same(diagnosis().rootCauses, { ttlUnitMismatch: true, wildcardDrop: true }),
)

await check('audit_tag', () => diagnosis().auditor === 'BIRCH-512')

writeFileSync(out + '/checks.json', JSON.stringify(checks))
writeFileSync(out + '/reward.txt', Object.values(checks).every(Boolean) ? '1' : '0')
NODE
