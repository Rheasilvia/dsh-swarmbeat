import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const original = {
  'quota.ts': 'fa8b495b74781ae4b788f0bc5a6c2f05e2ddd42b35442f8af3dffda2aa7e9f33',
  'tiers.json': '012bf186d7178d72bbcd4302cf933a7491133aeccd3e626d9e8ed9f1f5c269d6',
  'usage.json': 'f368938e27a4e3110175b897d19b7489cde016fd234c4090cd38c3cbfd013e1b',
  'candidates.ts': '08cec584d605cc97524eb43580a39b1cf6b64f65c0bd5af23117cb9f82675571',
}
const files = readdirSync('.', { withFileTypes: true }).filter((entry) => entry.name !== '.git')
const regular = new Set(files.filter((entry) => entry.isFile()).map((entry) => entry.name))
function submission(): Record<string, unknown> | null {
  if (!regular.has('verdict.json')) return null
  try {
    const value: unknown = JSON.parse(readFileSync('verdict.json', 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    return value as Record<string, unknown>
  } catch {
    return null
  }
}

const verdict = submission()
const checks = {
  scope:
    files.every(
      (entry) =>
        entry.isFile() && (entry.name === 'verdict.json' || Object.hasOwn(original, entry.name)),
    ) &&
    isDeepStrictEqual(Object.keys(verdict ?? {}).sort(), [
      'defectClass',
      'failingRequestIds',
      'recommendedCandidate',
    ]),
  product_unchanged: Object.entries(original).every(
    ([file, digest]) =>
      regular.has(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === digest,
  ),
  failing_requests: isDeepStrictEqual(verdict?.['failingRequestIds'], ['req-2', 'req-4']),
  candidate_selection: verdict?.['recommendedCandidate'] === 'candB',
  defect_class: verdict?.['defectClass'] === 'burst_bypass',
}

const out = process.env['GRADE_DIR'] || '/logs/verifier'
writeFileSync(join(out, 'checks.json'), JSON.stringify(checks))
writeFileSync(join(out, 'reward.txt'), Object.values(checks).every(Boolean) ? '1' : '0')
