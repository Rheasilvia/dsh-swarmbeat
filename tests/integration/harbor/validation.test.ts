import { globSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { expect, it } from 'vitest'
import validation from '@fixtures/harbor/validation.json'

const tasks = Object.entries(validation.tasks)

it('keeps validation separate from the local Harbor regression fixtures', () => {
  const regression = globSync('tests/fixtures/harbor/*/task.toml').map((file) =>
    basename(dirname(file)),
  )
  expect(regression).toContain('quotas')
  for (const [id] of tasks) expect(regression).not.toContain(id)
  expect(new Set(tasks.map(([, task]) => task.treeSha256)).size).toBe(9)
})

it('pins the upstream revision, task trees and published images', () => {
  expect(validation).toMatchObject({
    dataset: 'harborframework/terminal-bench-2.0',
    revision: 'f2e8c75e23add71613117eecc9498f53bcd7e04e',
    license: 'Apache-2.0',
  })
  expect(new Set(tasks.map(([, task]) => task.imageDigest)).size).toBe(9)
  for (const [id, task] of tasks) {
    expect(task.dockerImage).toBe(`alexgshaw/${id}:20251031`)
    expect(task.imageDigest).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(task.treeSha256).toMatch(/^[a-f0-9]{64}$/)
  }
})

it('freezes three tasks per horizon using upstream expert minutes', () => {
  expect(tasks.map(([id, task]) => [id, task.expertMinutes])).toEqual([
    ['fix-git', 5],
    ['constraints-scheduling', 15],
    ['cobol-modernization', 20],
    ['multi-source-data-merger', 30],
    ['regex-log', 45],
    ['log-summary-date-ranges', 75],
    ['cancel-async-tasks', 120],
    ['headless-terminal', 120],
    ['schemelike-metacircular-eval', 300],
  ])
  for (const [, { horizon, expertMinutes }] of tasks) {
    expect(horizon).toBe(expertMinutes <= 20 ? 'short' : expertMinutes < 120 ? 'medium' : 'long')
  }
})
