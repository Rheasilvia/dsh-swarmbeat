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

let inventory: { revision: string | null; sha256: string; version: string } | undefined
function currentCandidate() {
  inventory ??= z
    .object({ revision: z.string().nullable(), sha256: z.string(), version: z.string() })
    .parse(JSON.parse(run('--inventory').stdout))
  return inventory
}

const webSteps =
  'enabled goal parked waiting board graph overview members member-chat finished disabled re-enabled history reopened second-round uninstalled'.split(
    ' ',
  )

function writeWebReport(input: string, key: string, dsh: string, steps: string[]) {
  mkdirSync(join(input, 'web-' + key), { recursive: true })
  const candidate = currentCandidate()
  writeFileSync(
    join(input, 'web-' + key, 'report.json'),
    JSON.stringify({
      revision: candidate.revision,
      sha256: candidate.sha256,
      profile: 'web',
      dsh,
      plugin: { name: 'dsh-swarmbeat', version: candidate.version },
      result: 'pass',
      steps,
    }),
  )
}

it('accepts a Web report that omits the Desktop app version', () => {
  const input = join(dir, 'web-only')
  writeWebReport(input, 'base', '0.2.3-alpha.4', webSteps)
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop-base/report.json missing')
  expect(result.stderr).not.toContain('web-base/report.json')
})

it('blocks missing activation, member conversation and alpha panel checks despite passing labels', () => {
  const input = join(dir, 'incomplete')
  writeWebReport(input, 'rc', '0.2.2-rc.5', webSteps.slice(1))
  writeWebReport(
    input,
    'base',
    '0.2.3-alpha.4',
    webSteps.filter((step) => step !== 'member-chat'),
  )
  writeWebReport(input, 'alpha', '0.3.0-alpha.1', webSteps)
  const result = run(input)
  expect(result.status).toBe(1)
  for (const key of ['rc', 'base', 'alpha'])
    expect(result.stderr).toContain(`web-${key}/report.json failed`)
})
