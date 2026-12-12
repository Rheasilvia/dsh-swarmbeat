import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterAll, beforeAll, expect, it } from 'vitest'

const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-release-'))
let archive: string
beforeAll(() => {
  execFileSync('pnpm', ['--config.ignore-scripts=true', 'pack', '--pack-destination', dir])
  const name = readdirSync(dir).find((file) => file.endsWith('.tgz'))
  if (!name) throw new Error('Missing packed archive')
  archive = join(dir, name)
})
afterAll(() => rmSync(dir, { force: true, recursive: true }))

const run = (mode: string, input = archive) =>
  spawnSync(process.execPath, ['scripts/release.ts', input, mode], { encoding: 'utf8' })

it('records the actual packed bytes without qualifying a release from inventory alone', () => {
  const result = run('--inventory')
  expect(result.status, result.stderr).toBe(0)
  const inventory = z.looseObject({ files: z.array(z.string()) }).parse(JSON.parse(result.stdout))
  expect(inventory.files).toEqual(
    expect.arrayContaining(['lib/client.js', 'docs/DETAIL.zh.md', 'assets/icon.svg']),
  )
  expect(inventory).toMatchObject({
    mode: 'inventory',
    sha256: createHash('sha256').update(readFileSync(archive)).digest('hex'),
  })
})

it('blocks a tarball that includes contributor material or omits runtime files', () => {
  const badArchive = join(dir, 'bad.tgz')
  mkdirSync(join(dir, 'package'))
  writeFileSync(join(dir, 'package', 'AGENTS.md'), 'internal')
  writeFileSync(join(dir, 'package', 'package.json'), readFileSync('package.json'))
  execFileSync('tar', ['-czf', badArchive, '-C', dir, 'package/AGENTS.md', 'package/package.json'])
  const result = run('--inventory', badArchive)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('archive contents')
})

it('blocks the local rehearsal when a required environment has no evidence', () => {
  const result = run(dir)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('web-rc/report.json')
  expect(result.stderr).toContain('desktop-alpha/report.json')
  expect(result.stderr).toContain('profiles-base.jsonl')
  expect(result.stderr).toContain('sources-11.log')
})

it('rejects reports for another candidate even when every evidence file exists', () => {
  const stale = JSON.stringify({ sha256: '0'.repeat(64), result: 'pass' })
  for (const key of ['rc', 'base', 'alpha']) {
    for (const profile of ['web', 'desktop']) {
      const path = join(dir, `${profile}-${key}`)
      mkdirSync(path)
      writeFileSync(join(path, 'report.json'), stale)
    }
    writeFileSync(join(dir, `profiles-${key}.jsonl`), stale)
  }
  for (const major of [11, 12]) writeFileSync(join(dir, `sources-${major}.log`), 'PASS')
  const result = run(dir)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('web-base/report.json')
  expect(result.stderr).toContain('profiles-rc.jsonl')
  expect(result.stderr).toContain('sources-12.log')
})
