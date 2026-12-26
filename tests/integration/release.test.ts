import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterAll, beforeAll, expect, it } from 'vitest'

const MAX_TARBALL_BYTES = 312_000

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
  rc3: '0.3.0-rc.5',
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

function stepsFor(profile: 'web' | 'desktop', _key: HostKey) {
  const core = [
    'enabled',
    'goal',
    'parked',
    'panel-waiting',
    'waiting',
    'panel-running',
    'board',
    'graph',
    'overview',
    'members',
    'member-chat',
    'panel-done',
    'finished',
    'disabled',
    'panel-re-enabled',
    're-enabled',
    'panel-history',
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
          'GET /api/agy-swarm/graph 200',
          'GET /api/agy-swarm/history 200',
          'GET /api/agy-swarm/stage 200',
          'GET /api/agy-swarm/stage/content 206',
          'GET /api/agy-swarm/messages 200',
          'GET /api/agy-swarm/snapshot 200',
          'GET /api/agy-swarm/tasks 200',
          'GET /api/agy-swarm/view 200',
        ],
        frames: ['message #5', 'snapshot #9', 'message #10', 'message #12'],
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
  const profiles = ['acp', 'custom', 'headless', 'sdk', 'sdk-minimal', 'sdk-preset']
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
  const hosts = [{ dsh: hostVersions.rc3, cordis: '4.2.1', schemastery: '3.20.1' }]
  const results = hosts.map(({ dsh, cordis, schemastery }) => {
    const peers: Record<string, string> = {}
    for (const name of Object.keys(manifestInfo.peerDependencies)) {
      if (name === '@deepseek-ai/cordis') peers[name] = cordis
      else if (name === '@deepseek-ai/schemastery') peers[name] = schemastery
      else peers[name] = dsh
    }
    return {
      dsh,
      rejected: ['0.2.2-rc.5', '0.4.0-rc.1'].map((runtimeVersion) => ({
        name: 'dsh-swarmbeat',
        version: candidate.version,
        exempted: false,
        runtimeVersion,
        requirements: { 'engines.dsh': manifestInfo.engines.dsh },
      })),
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
      `Testing ${source} with DSH ${hostVersions.rc3}`,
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
  expect(inventory.files.some((file) => file.endsWith('.map'))).toBe(false)
  expect(statSync(archive).size).toBeLessThanOrEqual(MAX_TARBALL_BYTES)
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
  expect(result.stderr).toContain('web-rc3/report.json')
  expect(result.stderr).toContain('desktop-rc3/report.json')
  expect(result.stderr).toContain('profiles-rc3.jsonl')
  expect(result.stderr).toContain('sources-11.log')
  expect(result.stderr).toContain('sources-12.log')
  expect(result.stderr).toContain('compatibility.json missing')
})

it('rejects reports for another candidate even when every evidence file exists', () => {
  const input = join(dir, 'stale-candidate')
  mkdirSync(input)
  const stale = JSON.stringify({ sha256: '0'.repeat(64), result: 'pass' })
  for (const profile of ['web', 'desktop']) {
    const path = join(input, `${profile}-rc3`)
    mkdirSync(path)
    writeFileSync(join(path, 'report.json'), stale)
  }
  writeFileSync(join(input, 'profiles-rc3.jsonl'), stale)
  writeFileSync(join(input, 'compatibility.json'), stale)
  for (const major of [11, 12]) writeFileSync(join(input, `sources-${major}.log`), 'PASS')
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('compatibility.json failed')
  expect(result.stderr).toContain('web-rc3/report.json')
  expect(result.stderr).toContain('desktop-rc3/report.json')
  expect(result.stderr).toContain('profiles-rc3.jsonl')
  expect(result.stderr).toContain('sources-11.log')
  expect(result.stderr).toContain('sources-12.log')
})

it('accepts a Web report that omits the Desktop app version', () => {
  const input = join(dir, 'web-only')
  writeWebReport(input, 'rc3', hostVersions.rc3, stepsFor('web', 'rc3'))
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop-rc3/report.json missing')
  expect(result.stderr).not.toContain('web-rc3/report.json')
})

it('blocks missing activation, member conversation and 0.3.x panel checks despite passing labels', () => {
  const input = join(dir, 'incomplete')
  const rc3Steps = stepsFor('web', 'rc3')
  writeWebReport(
    input,
    'rc3',
    hostVersions.rc3,
    rc3Steps.filter((step) => step !== 'member-chat'),
  )
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('web-rc3/report.json failed')
})

it('requires ordered steps, matching runtimes, service transitions, read-only transport and 0.3.x compatibility', () => {
  const input = join(dir, 'contradictions')
  writeCompleteEvidence(input)
  const profileRowCount = (Object.keys(hostVersions) as HostKey[]).reduce((total, key) => {
    const lines = readFileSync(join(input, `profiles-${key}.jsonl`), 'utf8')
      .trim()
      .split('\n')
    return total + lines.length
  }, 0)
  expect(profileRowCount).toBe(6)
  const valid = run(input)
  expect(valid.status, valid.stderr).toBe(0)
  const desktopPath = join(input, 'desktop-rc3/report.json')
  const original = readFileSync(desktopPath, 'utf8')
  for (const invalid of [
    'POST /api/agy-swarm/stage 200',
    'GET /api/agy-swarm/unexpected 200',
    'GET /api/agy-swarm/graph 200',
    'GET /api/agy-swarm/stage 500',
  ]) {
    writeFileSync(desktopPath, original.replace('GET /api/agy-swarm/stage 200', invalid))
    const rejected = run(input)
    expect(rejected.status).toBe(1)
    expect(rejected.stderr).toContain('desktop-rc3/report.json failed')
  }
  for (const missing of [
    '"GET /api/agy-swarm/stage/content 206",',
    '"GET /api/agy-swarm/tasks 200",',
    '"GET /api/agy-swarm/history 200",',
  ]) {
    writeFileSync(desktopPath, original.replace(missing, ''))
    expect(run(input).stderr).toContain('desktop-rc3/report.json failed')
  }
  writeFileSync(
    desktopPath,
    original.replace(
      'GET /api/agy-swarm/stage/content 206',
      'GET /api/agy-swarm/stage/content 200',
    ),
  )
  expect(run(input).stderr).toContain('desktop-rc3/report.json failed')
  writeFileSync(desktopPath, original)
  const damaged = {
    'profiles-rc3.jsonl': ['"sdk-preset"', '"sdk-missing"'],
    'web-rc3/report.json': ['"panel-waiting"', '"panel-absent"'],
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
}, 20_000)

it('rejects compatibility reports with a stale rejected version, missing 0.3.0-rc.5 host or out-of-range peer', () => {
  const cases: {
    name: string
    mutate: (report: {
      results: {
        dsh: string
        rejected: { runtimeVersion: string }[]
        peers: Record<string, string>
      }[]
    }) => void
  }[] = [
    {
      name: 'wrong-rejected-version',
      mutate: (report) => {
        const rc3 = report.results[0]
        if (!rc3?.rejected[0]) throw new Error('Missing rejected fixture')
        rc3.rejected[0].runtimeVersion = '0.3.0-rc.5'
      },
    },
    {
      name: 'missing-lower-bound-rejected-version',
      mutate: (report) => {
        const rc3 = report.results[0]
        if (!rc3) throw new Error('Missing rc3 host fixture')
        rc3.rejected = rc3.rejected.filter((entry) => entry.runtimeVersion !== '0.2.2-rc.5')
      },
    },
    {
      name: 'missing-rc3-host',
      mutate: (report) => {
        report.results = report.results.filter((host) => host.dsh !== hostVersions.rc3)
      },
    },
    {
      name: 'missing-session-store-on-rc3',
      mutate: (report) => {
        const rc3 = report.results.find((host) => host.dsh === hostVersions.rc3)
        if (!rc3) throw new Error('Missing rc3 host fixture')
        delete rc3.peers['@deepseek-ai/dsh-session-store']
      },
    },
    {
      name: 'out-of-range-schemastery',
      mutate: (report) => {
        const rc3 = report.results.find((host) => host.dsh === hostVersions.rc3)
        if (!rc3) throw new Error('Missing rc3 host fixture')
        rc3.peers['@deepseek-ai/schemastery'] = '3.19.0'
      },
    },
    {
      name: 'mismatched-lockstep-peer',
      mutate: (report) => {
        const rc3 = report.results.find((host) => host.dsh === hostVersions.rc3)
        if (!rc3) throw new Error('Missing rc3 host fixture')
        rc3.peers['@deepseek-ai/dsh-agent'] = '0.2.2-rc.5'
      },
    },
  ]
  const compatSchema = z.looseObject({
    results: z.array(
      z.looseObject({
        dsh: z.string(),
        rejected: z.array(z.looseObject({ runtimeVersion: z.string() })),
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
}, 15_000)

it('qualifies all 6 cross-platform client reports and rejects missing or mismatched OS reports', () => {
  const full = join(dir, 'cross-platform-full')
  writeCompleteEvidence(full, true)
  const ok = run(full, archive, '--cross-platform')
  expect(ok.status, ok.stderr).toBe(0)
  const dryRun = z
    .looseObject({ mode: z.literal('local dry run'), clients: z.literal(6) })
    .parse(JSON.parse(ok.stdout))
  expect(dryRun).toMatchObject({ mode: 'local dry run', clients: 6 })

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
    'rc3',
    hostVersions.rc3,
    stepsFor('web', 'rc3'),
    'darwin-arm64',
  )
  writeWebReport(
    join(partial, 'windows'),
    'rc3',
    hostVersions.rc3,
    stepsFor('web', 'rc3'),
    'linux-x64',
  )
  const result = run(partial, archive, '--cross-platform')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('windows/web-rc3/report.json failed')
  expect(result.stderr).toContain('macos/desktop-rc3/report.json missing')
  expect(result.stderr).toContain('windows/desktop-rc3/report.json missing')
  expect(result.stderr).toContain('web-rc3/report.json missing')
  expect(result.stderr).not.toContain('macos/web-rc3/report.json')
}, 15_000)
