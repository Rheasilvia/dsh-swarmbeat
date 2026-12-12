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

const run = (mode: string, input = archive, ...flags: string[]) =>
  spawnSync(process.execPath, ['scripts/release.ts', input, mode, ...flags], { encoding: 'utf8' })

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
  expect(result.stderr).toContain('compatibility.json missing')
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

function writeWebReport(
  input: string,
  key: string,
  dsh: string,
  steps: string[],
  os = 'linux-x64',
) {
  mkdirSync(join(input, 'web-' + key), { recursive: true })
  const candidate = currentCandidate()
  writeFileSync(
    join(input, 'web-' + key, 'report.json'),
    JSON.stringify({
      revision: candidate.revision,
      sha256: candidate.sha256,
      profile: 'web',
      install: 'CLI plugin --profile web add local .tgz',
      os,
      node: 'v24.24.0',
      model: 'scripted loopback HTTP',
      browser: '159.0.8154.58',
      pageErrors: [],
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

it('requires ordered steps, matching runtimes, service transitions, read-only transport and host compatibility', () => {
  const input = join(dir, 'contradictions')
  const fixtures = '.scratch/swarmbeat-launch/evidence/11'
  const previous = z
    .object({ revision: z.string(), sha256: z.string() })
    .parse(JSON.parse(readFileSync(join(fixtures, 'dry-run.json'), 'utf8')))
  const candidate = currentCandidate()
  const damaged = {
    'profiles-rc.jsonl': ['"services"', '"absent"'],
    'profiles-base.jsonl': ['"core":true', '"core":false'],
    'profiles-alpha.jsonl': ['"core":false', '"core":true'],
    'web-rc/report.json': ['"install"', '"missing"'],
    'web-base/report.json': ['"enabled",\n    "goal"', '"goal", "enabled"'],
    'web-alpha/report.json': ['v24.24.0', 'v24.20.0'],
    'desktop-rc/report.json': ['"routes"', '"absent"'],
    'desktop-base/report.json': ['GET /api/agy-swarm/messages', 'POST /api/agy-swarm/messages'],
    'desktop-alpha/report.json': ['message #5', 'message #10'],
    'compatibility.json': ['"exempted": false', '"exempted": true'],
    'sources-11.log': ['11.28.5', '11.28.4'],
    'sources-12.log': ['12.29.0', '12.28.0'],
  } as const
  for (const file of Object.keys(damaged)) {
    mkdirSync(join(input, file, '..'), { recursive: true })
    writeFileSync(
      join(input, file),
      readFileSync(join(fixtures, file), 'utf8')
        .replaceAll(previous.revision, candidate.revision ?? '')
        .replaceAll(previous.sha256, candidate.sha256),
    )
  }
  const valid = run(input)
  expect(valid.status, valid.stderr).toBe(0)
  for (const [file, [before, after]] of Object.entries(damaged)) {
    const path = join(input, file)
    const raw = readFileSync(path, 'utf8')
    expect(raw).toContain(before)
    writeFileSync(path, raw.replace(before, after))
  }
  const invalid = run(input)
  expect(invalid.status).toBe(1)
  for (const file of Object.keys(damaged)) expect(invalid.stderr).toContain(file + ' failed')
})

it('requires native macOS and Windows reports for the same cross-platform archive', () => {
  const input = join(dir, 'cross-platform')
  writeWebReport(join(input, 'macos'), 'base', '0.2.3-alpha.4', webSteps, 'darwin-arm64')
  writeWebReport(join(input, 'windows'), 'base', '0.2.3-alpha.4', webSteps, 'win32-x64')
  writeWebReport(join(input, 'windows'), 'rc', '0.2.2-rc.5', webSteps, 'linux-x64')
  const result = run(input, archive, '--cross-platform')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('windows/web-rc/report.json failed')
  expect(result.stderr).toContain('macos/desktop-alpha/report.json missing')
  expect(result.stderr).toContain('windows/desktop-base/report.json missing')
  expect(result.stderr).toContain('web-base/report.json missing')
  expect(result.stderr).not.toContain('macos/web-base/report.json')
  expect(result.stderr).not.toContain('windows/web-base/report.json')
})
