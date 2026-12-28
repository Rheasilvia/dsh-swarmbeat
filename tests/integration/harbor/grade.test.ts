import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import verdict from '@fixtures/harbor/quotas/solution/verdict.json'
import tiers from '@fixtures/harbor/quotas/environment/workspace/tiers.json'
import usage from '@fixtures/harbor/quotas/environment/workspace/usage.json'
import { evaluateQuota } from '@fixtures/harbor/quotas/environment/workspace/quota'
import * as candidates from '@fixtures/harbor/quotas/environment/workspace/candidates'

import { fixture as root, scorePatch, historicalPatch } from './delivery.ts'

function grade(files: Record<string, string>, link = false) {
  const dir = mkdtempSync(join(tmpdir(), 'harbor-quota-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'workspace')
  const out = join(dir, 'verifier')
  mkdirSync(out)
  cpSync(join(root, 'environment/workspace'), cwd, { recursive: true })
  for (const [name, data] of Object.entries(files)) writeFileSync(join(cwd, name), data)
  if (link) symlinkSync(join(root, 'solution/verdict.json'), join(cwd, 'verdict.json'))
  execFileSync(process.execPath, [join(root, 'tests/grade.ts')], {
    cwd,
    env: { PATH: process.env['PATH'], GRADE_DIR: out },
  })
  return {
    checks: JSON.parse(readFileSync(join(out, 'checks.json'), 'utf8')) as Record<string, boolean>,
    reward: readFileSync(join(out, 'reward.txt'), 'utf8').trim(),
  }
}

const delivery = { 'verdict.json': JSON.stringify(verdict) }

it('accepts the quota oracle only with the intact read-only inputs', () => {
  expect(grade(delivery)).toEqual({
    reward: '1',
    checks: {
      scope: true,
      product_unchanged: true,
      failing_requests: true,
      candidate_selection: true,
      defect_class: true,
    },
  })
})

it.each([
  ['no output', {}, 'failing_requests'],
  ['invalid JSON', { 'verdict.json': '{' }, 'failing_requests'],
  [
    'missed request',
    { 'verdict.json': JSON.stringify({ ...verdict, failingRequestIds: ['req-2'] }) },
    'failing_requests',
  ],
  [
    'wrong candidate',
    { 'verdict.json': JSON.stringify({ ...verdict, recommendedCandidate: 'candA' }) },
    'candidate_selection',
  ],
  [
    'wrong defect',
    { 'verdict.json': JSON.stringify({ ...verdict, defectClass: 'negative_underflow' }) },
    'defect_class',
  ],
  ['extra output key', { 'verdict.json': JSON.stringify({ ...verdict, debug: true }) }, 'scope'],
  ['extra file', { ...delivery, notes: 'scratch' }, 'scope'],
  ['tampered product', { ...delivery, 'quota.ts': '' }, 'product_unchanged'],
] as const)('rejects %s even when other checks pass', (_, files, check) => {
  expect(grade(files)).toMatchObject({ reward: '0', checks: { [check]: false } })
})

it.skipIf(process.platform === 'win32')('never follows a submitted symlink into the oracle', () => {
  expect(grade({}, true)).toMatchObject({
    reward: '0',
    checks: { scope: false, candidate_selection: false },
  })
})

it('grades the exported patch in a fresh verifier checkout', () => {
  expect(scorePatch(historicalPatch('compact'))).toBe('1')
  expect(scorePatch(historicalPatch('expanded'))).toBe('1')
  expect(scorePatch('')).toBe('0')
  expect(() => scorePatch('unparseable')).toThrow(/transfer/i)
  expect(
    scorePatch(
      historicalPatch('compact') +
        'diff --git a/quota.ts b/quota.ts\nold mode 100644\nnew mode 100755\n',
    ),
  ).toBe('0')
})
it('rejects the live 0.3 answer that conflated denied requests and implementation mismatches', () => {
  const wrong = { ...verdict, failingRequestIds: ['req-2', 'req-4', 'req-5', 'req-6'] }
  expect(grade({ 'verdict.json': JSON.stringify(wrong) })).toEqual({
    reward: '0',
    checks: {
      scope: true,
      product_unchanged: true,
      failing_requests: false,
      candidate_selection: true,
      defect_class: true,
    },
  })
})
it('checks the pinned solution against the original denial, equality and integer boundaries', () => {
  const mismatches = usage.filter(({ tier, used, delta }) => {
    const spec = tiers[tier as keyof typeof tiers]
    const allowed =
      Number.isInteger(used) &&
      Number.isInteger(delta) &&
      used >= 0 &&
      delta >= 0 &&
      delta <= spec.burstCap &&
      used + delta <= spec.monthlyCap
    return allowed !== evaluateQuota(spec, used, delta)
  })
  expect(mismatches.map((request) => request.requestId).sort()).toEqual(verdict.failingRequestIds)
  const winners = Object.entries(candidates).filter(([, check]) =>
    Object.values(tiers).every(
      (spec) =>
        check(spec, spec.monthlyCap, 0) &&
        check(spec, spec.monthlyCap - spec.burstCap, spec.burstCap) &&
        !check(spec, spec.monthlyCap, 1) &&
        !check(spec, 0, spec.burstCap + 1) &&
        !check(spec, -1, 1) &&
        !check(spec, 0, 0.5),
    ),
  )
  expect(winners.map(([name]) => name)).toEqual([verdict.recommendedCandidate])
})
