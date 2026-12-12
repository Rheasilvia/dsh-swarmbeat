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

const hostVersions = {
  rc: '0.2.2-rc.5',
  base: '0.2.3-alpha.4',
  alpha: '0.3.0-alpha.1',
  rc3: '0.3.0-rc.1',
} as const
type HostKey = keyof typeof hostVersions

const manifestInfo = z
  .object({
    engines: z.object({ dsh: z.string() }),
    peerDependencies: z.record(z.string(), z.string()),
  })
  .parse(JSON.parse(readFileSync('package.json', 'utf8')))

let cachedCandidate: { revision: string | null; sha256: string; version: string } | undefined
function currentCandidate() {
  cachedCandidate ??= z
    .object({ revision: z.string().nullable(), sha256: z.string(), version: z.string() })
    .parse(JSON.parse(run('--inventory').stdout))
  return cachedCandidate
}

function stepsFor(profile: 'web' | 'desktop', key: HostKey) {
  const dsh = hostVersions[key]
  const panel = (step: string) => (dsh.startsWith('0.3.') ? ['panel-' + step] : [])
  const core = [
    'enabled',
    'goal',
    'parked',
    ...panel('waiting'),
    'waiting',
    ...panel('running'),
    'board',
    'graph',
    'overview',
    'members',
    'member-chat',
    ...panel('done'),
    'finished',
    'disabled',
    ...panel('re-enabled'),
    're-enabled',
    ...panel('history'),
    'history',
    'reopened',
    'second-round',
  ]
  if (profile === 'desktop') {
    return [
      'uninitialized',
      'installed',
      ...core,
      'read-only-events',
      'uninstalled',
      'cli-installed',
      'web-unchanged',
    ]
  }
  return [...core, 'uninstalled']
}

function writeWebReport(
  input: string,
  key: HostKey,
  dsh: string,
  steps: string[],
  os = 'linux-x64',
) {
  mkdirSync(join(input, 'web-' + key), { recursive: true })
  const candidate = currentCandidate()
  writeFileSync(
    join(input, 'web-' + key, 'report.json'),
    JSON.stringify(
      {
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
      },
      null,
      2,
    ),
  )
}

function writeDesktopReport(input: string, key: HostKey, dsh: string, os = 'linux-x64') {
  mkdirSync(join(input, 'desktop-' + key), { recursive: true })
  const candidate = currentCandidate()
  writeFileSync(
    join(input, 'desktop-' + key, 'report.json'),
    JSON.stringify(
      {
        revision: candidate.revision,
        sha256: candidate.sha256,
        profile: 'desktop',
        install: 'Electron Plugins and Desktop CLI, local .tgz',
        os,
        desktop: dsh,
        dsh,
        nodeVersion: 'v24.24.0',
        pnpmVersion: '11.28.5',
        model: 'scripted HTTP loopback',
        agent: 'Mozilla/5.0 Electron/39.0.0',
        routes: [
          'GET /api/agy-swarm/events 200',
          'GET /api/agy-swarm/messages 200',
          'GET /api/agy-swarm/snapshot 200',
          'GET /api/agy-swarm/view 200',
        ],
        frames: ['message #5', 'snapshot #9', 'message #10'],
        plugin: { name: 'dsh-swarmbeat', version: candidate.version },
        result: 'pass',
        steps: stepsFor('desktop', key),
      },
      null,
      2,
    ),
  )
}

function writeProfiles(input: string, key: HostKey, dsh: string) {
  const candidate = currentCandidate()
  const profiles = ['acp', 'custom', 'headless', 'sdk', 'sdk-minimal']
  if (dsh.startsWith('0.3.')) profiles.push('sdk-preset')
  const rows = profiles.map((profile) => {
    const services = {
      commands: profile !== 'sdk-minimal',
      subagents: profile !== 'sdk-minimal',
      sessions: true,
      connection: profile === 'sdk' || profile === 'sdk-preset',
    }
    return JSON.stringify({
      sha256: candidate.sha256,
      pluginVersion: candidate.version,
      node: 'v24.24.0',
      platform: 'linux',
      arch: 'x64',
      version: dsh,
      profile,
      install: true,
      loaded: {
        ready: true,
        passed: true,
        operation: true,
        exit: 0,
        services: { ...services, core: true, idle: true },
      },
      remove: true,
      restored: {
        ready: true,
        passed: true,
        operation: true,
        exit: 0,
        services: { ...services, core: false, idle: false },
      },
    })
  })
  writeFileSync(join(input, `profiles-${key}.jsonl`), rows.join('\n') + '\n')
}

function writeCompatibility(input: string) {
  const candidate = currentCandidate()
  const hosts = [
    { dsh: hostVersions.base, cordis: '4.2.0-alpha.4', schemastery: '3.20.0-alpha.3' },
    { dsh: hostVersions.alpha, cordis: '4.2.0', schemastery: '3.20.0-alpha.4' },
    { dsh: hostVersions.rc3, cordis: '4.2.0', schemastery: '3.20.0' },
  ]
  const results = hosts.map(({ dsh, cordis, schemastery }) => {
    const peers: Record<string, string> = {}
    for (const name of Object.keys(manifestInfo.peerDependencies)) {
      if (name === '@deepseek-ai/cordis') peers[name] = cordis
      else if (name === '@deepseek-ai/schemastery') peers[name] = schemastery
      else peers[name] = dsh
    }
    return {
      dsh,
      negative: {
        name: 'dsh-swarmbeat',
        version: candidate.version,
        exempted: false,
        runtimeVersion: '0.3.0-rc.2',
        requirements: { 'engines.dsh': manifestInfo.engines.dsh },
      },
      peers,
    }
  })
  writeFileSync(
    join(input, 'compatibility.json'),
    JSON.stringify(
      { sha256: candidate.sha256, engines: manifestInfo.engines.dsh, results },
      null,
      2,
    ),
  )
}

function writeSources(input: string, major: 11 | 12) {
  const candidate = currentCandidate()
  const pnpm = major === 11 ? '11.28.5' : '12.29.0'
  const sources = ['registry', 'HTTP', 'archive', 'directory', 'source DSH + directory', 'Git']
  const lines = [
    `linux/x64 · Node v24.24.0 · pnpm ${pnpm}`,
    `Git ${candidate.revision ?? ''} · archive SHA-256 ${candidate.sha256}`,
    ...sources.flatMap((source) => [
      `Testing ${source} with DSH ${hostVersions.base}`,
      `PASS ${source} · dsh-swarmbeat@${candidate.version} · host, client module, remove, restart`,
    ]),
  ]
  writeFileSync(join(input, `sources-${major}.log`), lines.join('\n') + '\n')
}

function writeCompleteEvidence(input: string, crossPlatform = false) {
  mkdirSync(input, { recursive: true })
  const keys = Object.keys(hostVersions) as HostKey[]
  for (const key of keys) {
    const dsh = hostVersions[key]
    writeWebReport(input, key, dsh, stepsFor('web', key), 'linux-x64')
    writeDesktopReport(input, key, dsh, 'linux-x64')
    writeProfiles(input, key, dsh)
    if (crossPlatform) {
      writeWebReport(join(input, 'macos'), key, dsh, stepsFor('web', key), 'darwin-arm64')
      writeDesktopReport(join(input, 'macos'), key, dsh, 'darwin-arm64')
      writeWebReport(join(input, 'windows'), key, dsh, stepsFor('web', key), 'win32-x64')
      writeDesktopReport(join(input, 'windows'), key, dsh, 'win32-x64')
    }
  }
  writeCompatibility(input)
  writeSources(input, 11)
  writeSources(input, 12)
}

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

it('blocks a tarball whose dependencies include any @deepseek-ai/dsh* package', () => {
  const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
  for (const forbidden of ['@deepseek-ai/dsh-brand', '@deepseek-ai/dsh']) {
    const stage = join(dir, 'guardrail-' + forbidden.replace(/[^a-z0-9-]/g, '_'))
    mkdirSync(stage, { recursive: true })
    execFileSync('tar', ['-xzf', archive, '-C', stage])
    const manifestPath = join(stage, 'package', 'package.json')
    const parsed = z
      .looseObject({ dependencies: z.record(z.string(), z.string()).optional() })
      .parse(JSON.parse(readFileSync(manifestPath, 'utf8')))
    parsed.dependencies = { ...parsed.dependencies, [forbidden]: '0.3.0-rc.1' }
    writeFileSync(manifestPath, JSON.stringify(parsed, null, 2) + '\n')
    const tampered = join(stage, 'tampered.tgz')
    execFileSync('tar', ['-czf', tampered, '-C', stage, ...entries])
    const result = run('--inventory', tampered)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('dependencies')
    expect(result.stderr).toContain(forbidden)
    expect(result.stderr).not.toContain('Unexpected packed manifest')
  }
})

it('blocks the local rehearsal when a required environment has no evidence', () => {
  const input = join(dir, 'empty-evidence')
  mkdirSync(input)
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('web-rc/report.json')
  expect(result.stderr).toContain('desktop-alpha/report.json')
  expect(result.stderr).toContain('web-rc3/report.json')
  expect(result.stderr).toContain('desktop-rc3/report.json')
  expect(result.stderr).toContain('profiles-base.jsonl')
  expect(result.stderr).toContain('profiles-rc3.jsonl')
  expect(result.stderr).toContain('sources-11.log')
  expect(result.stderr).toContain('sources-12.log')
  expect(result.stderr).toContain('compatibility.json missing')
})

it('rejects reports for another candidate even when every evidence file exists', () => {
  const input = join(dir, 'stale-candidate')
  mkdirSync(input)
  const stale = JSON.stringify({ sha256: '0'.repeat(64), result: 'pass' })
  for (const key of ['rc', 'base', 'alpha', 'rc3']) {
    for (const profile of ['web', 'desktop']) {
      const path = join(input, `${profile}-${key}`)
      mkdirSync(path)
      writeFileSync(join(path, 'report.json'), stale)
    }
    writeFileSync(join(input, `profiles-${key}.jsonl`), stale)
  }
  writeFileSync(join(input, 'compatibility.json'), stale)
  for (const major of [11, 12]) writeFileSync(join(input, `sources-${major}.log`), 'PASS')
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('compatibility.json failed')
  expect(result.stderr).toContain('web-base/report.json')
  expect(result.stderr).toContain('web-rc3/report.json')
  expect(result.stderr).toContain('desktop-alpha/report.json')
  expect(result.stderr).toContain('profiles-rc.jsonl')
  expect(result.stderr).toContain('profiles-rc3.jsonl')
  expect(result.stderr).toContain('sources-11.log')
  expect(result.stderr).toContain('sources-12.log')
})

it('accepts a Web report that omits the Desktop app version', () => {
  const input = join(dir, 'web-only')
  writeWebReport(input, 'base', hostVersions.base, stepsFor('web', 'base'))
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop-base/report.json missing')
  expect(result.stderr).not.toContain('web-base/report.json')
})

it('blocks missing activation, member conversation and 0.3.x panel checks despite passing labels', () => {
  const input = join(dir, 'incomplete')
  const baseSteps = stepsFor('web', 'base')
  writeWebReport(input, 'rc', hostVersions.rc, baseSteps.slice(1))
  writeWebReport(
    input,
    'base',
    hostVersions.base,
    baseSteps.filter((step) => step !== 'member-chat'),
  )
  writeWebReport(input, 'alpha', hostVersions.alpha, baseSteps)
  writeWebReport(input, 'rc3', hostVersions.rc3, baseSteps)
  const result = run(input)
  expect(result.status).toBe(1)
  for (const key of ['rc', 'base', 'alpha', 'rc3'])
    expect(result.stderr).toContain(`web-${key}/report.json failed`)
})

it('requires ordered steps, matching runtimes, service transitions, read-only transport and 4-host compatibility', () => {
  const input = join(dir, 'contradictions')
  writeCompleteEvidence(input)
  const profileRowCount = (Object.keys(hostVersions) as HostKey[]).reduce((total, key) => {
    const lines = readFileSync(join(input, `profiles-${key}.jsonl`), 'utf8')
      .trim()
      .split('\n')
    return total + lines.length
  }, 0)
  expect(profileRowCount).toBe(22)
  const valid = run(input)
  expect(valid.status, valid.stderr).toBe(0)
  const damaged = {
    'profiles-rc.jsonl': ['"services"', '"absent"'],
    'profiles-base.jsonl': ['"core":true', '"core":false'],
    'profiles-alpha.jsonl': ['"core":false', '"core":true'],
    'profiles-rc3.jsonl': ['"sdk-preset"', '"sdk-missing"'],
    'web-rc/report.json': ['"install"', '"missing"'],
    'web-base/report.json': ['"enabled",\n    "goal"', '"goal", "enabled"'],
    'web-alpha/report.json': ['v24.24.0', 'v24.20.0'],
    'web-rc3/report.json': ['"panel-waiting"', '"panel-absent"'],
    'desktop-rc/report.json': ['"routes"', '"absent"'],
    'desktop-base/report.json': ['GET /api/agy-swarm/messages', 'POST /api/agy-swarm/messages'],
    'desktop-alpha/report.json': ['message #5', 'message #10'],
    'desktop-rc3/report.json': ['"panel-history"', '"panel-skipped"'],
    'compatibility.json': ['"exempted": false', '"exempted": true'],
    'sources-11.log': ['11.28.5', '11.28.4'],
    'sources-12.log': ['12.29.0', '12.28.0'],
  } as const
  for (const [file, [before, after]] of Object.entries(damaged)) {
    const path = join(input, file)
    const raw = readFileSync(path, 'utf8')
    expect(raw, file).toContain(before)
    writeFileSync(path, raw.replace(before, after))
  }
  const invalid = run(input)
  expect(invalid.status).toBe(1)
  for (const file of Object.keys(damaged)) expect(invalid.stderr).toContain(file + ' failed')
})

it('rejects compatibility reports with a stale negative version, missing 0.3.0-rc.1 host or out-of-range peer', () => {
  const cases: {
    name: string
    mutate: (report: {
      results: {
        dsh: string
        negative: { runtimeVersion: string }
        peers: Record<string, string>
      }[]
    }) => void
  }[] = [
    {
      name: 'wrong-negative-version',
      mutate: (report) => {
        for (const host of report.results) host.negative.runtimeVersion = '0.3.0-alpha.2'
      },
    },
    {
      name: 'missing-rc3-host',
      mutate: (report) => {
        report.results = report.results.filter((host) => host.dsh !== hostVersions.rc3)
      },
    },
    {
      name: 'out-of-range-schemastery',
      mutate: (report) => {
        const rc3 = report.results.find((host) => host.dsh === hostVersions.rc3)
        if (!rc3) throw new Error('Missing rc3 host fixture')
        rc3.peers['@deepseek-ai/schemastery'] = '3.18.0'
      },
    },
    {
      name: 'mismatched-lockstep-peer',
      mutate: (report) => {
        const rc3 = report.results.find((host) => host.dsh === hostVersions.rc3)
        if (!rc3) throw new Error('Missing rc3 host fixture')
        rc3.peers['@deepseek-ai/dsh-agent'] = hostVersions.alpha
      },
    },
  ]
  const compatSchema = z.looseObject({
    results: z.array(
      z.looseObject({
        dsh: z.string(),
        negative: z.looseObject({ runtimeVersion: z.string() }),
        peers: z.record(z.string(), z.string()),
      }),
    ),
  })
  for (const { name, mutate } of cases) {
    const input = join(dir, 'compat-' + name)
    writeCompleteEvidence(input)
    const compatPath = join(input, 'compatibility.json')
    const parsed = compatSchema.parse(JSON.parse(readFileSync(compatPath, 'utf8')))
    mutate(parsed)
    writeFileSync(compatPath, JSON.stringify(parsed, null, 2))
    const result = run(input)
    expect(result.status, name).toBe(1)
    expect(result.stderr, name).toContain('compatibility.json failed')
  }
})

it('qualifies all 24 cross-platform client reports and rejects missing or mismatched OS reports', () => {
  const full = join(dir, 'cross-platform-full')
  writeCompleteEvidence(full, true)
  const ok = run(full, archive, '--cross-platform')
  expect(ok.status, ok.stderr).toBe(0)
  const dryRun = z
    .looseObject({ mode: z.literal('local dry run'), clients: z.literal(24) })
    .parse(JSON.parse(ok.stdout))
  expect(dryRun).toMatchObject({ mode: 'local dry run', clients: 24 })

  const macosRc3 = join(full, 'macos', 'web-rc3', 'report.json')
  writeFileSync(macosRc3, readFileSync(macosRc3, 'utf8').replace('"panel-done"', '"panel-missing"'))
  const windowsRc3 = join(full, 'windows', 'desktop-rc3', 'report.json')
  writeFileSync(windowsRc3, readFileSync(windowsRc3, 'utf8').replace('win32-x64', 'linux-x64'))
  const faulted = run(full, archive, '--cross-platform')
  expect(faulted.status).toBe(1)
  expect(faulted.stderr).toContain('macos/web-rc3/report.json failed')
  expect(faulted.stderr).toContain('windows/desktop-rc3/report.json failed')
  expect(faulted.stderr).not.toContain('web-rc3/report.json missing')
  expect(faulted.stderr).not.toContain('macos/desktop-rc3/report.json')

  const partial = join(dir, 'cross-platform-partial')
  writeWebReport(
    join(partial, 'macos'),
    'base',
    hostVersions.base,
    stepsFor('web', 'base'),
    'darwin-arm64',
  )
  writeWebReport(
    join(partial, 'windows'),
    'base',
    hostVersions.base,
    stepsFor('web', 'base'),
    'win32-x64',
  )
  writeWebReport(
    join(partial, 'windows'),
    'rc',
    hostVersions.rc,
    stepsFor('web', 'rc'),
    'linux-x64',
  )
  const result = run(partial, archive, '--cross-platform')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('windows/web-rc/report.json failed')
  expect(result.stderr).toContain('macos/desktop-alpha/report.json missing')
  expect(result.stderr).toContain('macos/desktop-rc3/report.json missing')
  expect(result.stderr).toContain('windows/desktop-base/report.json missing')
  expect(result.stderr).toContain('web-base/report.json missing')
  expect(result.stderr).not.toContain('macos/web-base/report.json')
  expect(result.stderr).not.toContain('windows/web-base/report.json')
})
