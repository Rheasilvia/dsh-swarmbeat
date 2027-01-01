import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  linkSync,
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

const MAX_TARBALL_BYTES = 376_000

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

const hostAnchors = {
  rc3: {
    version: '0.3.0-rc.5',
    revision: '42235f1263a2e7bd2e07617d27f498dcbb77a261',
    line: '0.3',
    cordis: '4.2.1',
    schemastery: '3.20.1',
  },
  rc4: {
    version: '0.4.0-rc.1',
    revision: 'a27af8b2726eccfcbdbffc1c79b5100248bb81bc',
    line: '0.4',
    cordis: '4.3.0',
    schemastery: '3.21.0',
  },
} as const
type HostKey = keyof typeof hostAnchors
const hostKeys = Object.keys(hostAnchors) as HostKey[]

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
    'tell-delivered',
    'member-control',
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
        hostRevision: hostAnchors[key].revision,
        storageBackend: 'jsonl',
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
        hostRevision: hostAnchors[key].revision,
        storageBackend: 'jsonl',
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
          'GET /api/agy-swarm/snapshot 404',
          'GET /api/agy-swarm/tasks 200',
          'GET /api/agy-swarm/turns 200',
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
      revision: candidate.revision,
      hostRevision: hostAnchors[key].revision,
      storageBackend: 'jsonl',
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
  const results = hostKeys.map((key) => {
    const { version: dsh, line, cordis, schemastery } = hostAnchors[key]
    const peers: Record<string, string> = {}
    for (const name of Object.keys(manifestInfo.peerDependencies)) {
      if (name === '@deepseek-ai/cordis') peers[name] = cordis
      else if (name === '@deepseek-ai/schemastery') peers[name] = schemastery
      else peers[name] = dsh
    }
    return {
      dsh,
      dshRangeSatisfied: true,
      peerCheck: { includePrerelease: false, passed: true },
      runtime: { line, hostActive: true, clientActive: true },
      rejected: ['0.2.2-rc.5', '0.5.0'].map((runtimeVersion) => ({
        name: 'dsh-swarmbeat',
        version: candidate.version,
        exempted: false,
        runtimeVersion,
        requirements: { 'engines.dsh': manifestInfo.engines.dsh },
        dshRangeSatisfied: false,
        peerRangeSatisfied: false,
      })),
      runtimeInactive: [
        {
          runtimeVersion: '0.4.1-rc.1',
          dshRangeSatisfied: true,
          installerAdmitted: true,
          peerRangeSatisfied: false,
          hostActive: false,
          clientActive: false,
        },
        {
          runtimeVersion: '0.4.0-rc.1.preview',
          dshRangeSatisfied: true,
          installerAdmitted: true,
          peerRangeSatisfied: true,
          hostActive: false,
          clientActive: false,
        },
      ],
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

function writeSources(input: string, key: HostKey, major: 11 | 12) {
  const candidate = currentCandidate()
  const pnpm = major === 11 ? '11.28.5' : '12.29.0'
  const sources = ['registry', 'HTTP', 'archive', 'directory', 'source DSH + directory', 'Git']
  const lines = [
    `linux/x64 · Node v24.24.0 · pnpm ${pnpm}`,
    `Git ${candidate.revision ?? ''} · archive SHA-256 ${candidate.sha256}`,
    ...sources.flatMap((source) => [
      `Testing ${source} with DSH ${hostAnchors[key].version}`,
      `PASS ${source} · dsh-swarmbeat@${candidate.version} · host, client module, remove, restart`,
    ]),
  ]
  writeFileSync(join(input, `sources-${key}-${major}.log`), lines.join('\n') + '\n')
}

function writeBoundariesReport(
  input: string,
  key: HostKey,
  dsh: string,
  os: 'linux-x64' | 'darwin-arm64' | 'win32-x64' = 'linux-x64',
) {
  mkdirSync(input, { recursive: true })
  const candidate = currentCandidate()
  const sandboxBackend =
    os === 'linux-x64' ? 'landlock' : os === 'darwin-arm64' ? 'seatbelt' : 'windows-acl'
  const extraRootSubprocessAllowed = os !== 'win32-x64'
  const checks = [
    {
      id: `boundaries.${key}.fs-seatbelt-symlink-and-deleted-worktree`,
      status: 'pass',
      detail: `sandbox verified on ${sandboxBackend}`,
      evidence: {
        dsh,
        sandboxBackend,
        shellTool: os === 'win32-x64' ? 'pwsh' : 'bash',
        allowedWorktreeFsWrite: true,
        allowedWorktreeShellWrite: true,
        repoUntouched: true,
      },
    },
    {
      id: `boundaries.${key}.os-writable-roots-and-sandbox-backend`,
      status: 'pass',
      detail: `additionalWritableRoots verified on ${sandboxBackend}`,
      evidence: {
        dsh,
        sandboxBackend,
        extraRootFileToolAllowed: true,
        extraRootSubprocessAllowed,
      },
    },
    ...(hostAnchors[key].line === '0.4'
      ? [
          {
            id: `boundaries.${key}.local-only-remote-reject-and-danger-mode`,
            status: 'pass',
            detail: 'local-only verified',
            evidence: { dsh },
          },
        ]
      : []),
    {
      id: `boundaries.${key}.quota-cancel-and-finish-reopen`,
      status: 'pass',
      detail: 'lifecycle verified',
      evidence: { dsh },
    },
  ]
  writeFileSync(
    join(input, `boundaries-${key}.json`),
    JSON.stringify(
      {
        os,
        node: 'v24.24.0',
        revision: candidate.revision,
        hostRevision: hostAnchors[key].revision,
        dsh,
        storageBackend: 'jsonl',
        sandboxBackend,
        sha256: candidate.sha256,
        suite: 'boundaries',
        result: 'pass',
        passed: checks.length,
        failed: 0,
        total: checks.length,
        checks,
      },
      null,
      2,
    ),
  )
}

function writeCompleteEvidence(input: string, crossPlatform = false) {
  mkdirSync(input, { recursive: true })
  for (const key of hostKeys) {
    const dsh = hostAnchors[key].version
    writeWebReport(input, key, dsh, stepsFor('web', key), 'linux-x64')
    writeDesktopReport(input, key, dsh, 'linux-x64')
    writeBoundariesReport(input, key, dsh, 'linux-x64')
    writeProfiles(input, key, dsh)
    writeSources(input, key, 11)
    writeSources(input, key, 12)
    if (crossPlatform) {
      writeWebReport(join(input, 'macos'), key, dsh, stepsFor('web', key), 'darwin-arm64')
      writeDesktopReport(join(input, 'macos'), key, dsh, 'darwin-arm64')
      writeBoundariesReport(join(input, 'macos'), key, dsh, 'darwin-arm64')
      writeWebReport(join(input, 'windows'), key, dsh, stepsFor('web', key), 'win32-x64')
      writeDesktopReport(join(input, 'windows'), key, dsh, 'win32-x64')
      writeBoundariesReport(join(input, 'windows'), key, dsh, 'win32-x64')
    }
  }
  writeCompatibility(input)
}

it('records the actual packed bytes without qualifying a release from inventory alone', () => {
  const result = run('--inventory')
  expect(result.status, result.stderr).toBe(0)
  const inventory = z.looseObject({ files: z.array(z.string()) }).parse(JSON.parse(result.stdout))
  expect(inventory.files).toEqual(
    expect.arrayContaining([
      'lib/client.js',
      'lib/providers/dsh-03.js',
      'lib/providers/dsh-04.js',
      'lib/providers/shared.js',
      'docs/DETAIL.zh.md',
      'assets/icon.svg',
    ]),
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

function inspectModifiedPackage(edit: (root: string) => void) {
  const stage = mkdtempSync(join(dir, 'inventory-'))
  const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split('\n')
  execFileSync('tar', ['-xzf', archive, '-C', stage])
  edit(join(stage, 'package'))
  const tampered = join(stage, 'tampered.tgz')
  execFileSync('tar', ['-czf', tampered, '-C', stage, ...entries])
  return run('--inventory', tampered)
}

it('rejects a hard link even with the complete archive file list', () => {
  const result = inspectModifiedPackage((root) => {
    const icon = join(root, 'assets/icon.svg')
    rmSync(icon)
    linkSync(join(root, 'LICENSE'), icon)
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Archive must contain only regular files')
})

it.each(['empty', 'modified'])('rejects %s runtime contents under the expected name', (mode) => {
  const result = inspectModifiedPackage((root) => {
    const path = join(root, 'lib/client.js')
    const bytes = readFileSync(path)
    bytes[0] = bytes[0]! ^ 1
    writeFileSync(path, mode === 'empty' ? bytes.subarray(0, 0) : bytes)
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Stale or empty archive file lib/client.js')
})

it('blocks a tarball whose dependencies include any @deepseek-ai/dsh* package', () => {
  for (const forbidden of ['@deepseek-ai/dsh-brand', '@deepseek-ai/dsh']) {
    const result = inspectModifiedPackage((root) => {
      const manifestPath = join(root, 'package.json')
      const parsed = z
        .looseObject({ dependencies: z.record(z.string(), z.string()).optional() })
        .parse(JSON.parse(readFileSync(manifestPath, 'utf8')))
      parsed.dependencies = { ...parsed.dependencies, [forbidden]: '0.4.0-rc.1' }
      writeFileSync(manifestPath, JSON.stringify(parsed, null, 2) + '\n')
    })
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
  for (const key of hostKeys) {
    expect(result.stderr).toContain(`web-${key}/report.json`)
    expect(result.stderr).toContain(`desktop-${key}/report.json`)
    expect(result.stderr).toContain(`boundaries-${key}.json`)
    expect(result.stderr).toContain(`profiles-${key}.jsonl`)
    expect(result.stderr).toContain(`sources-${key}-11.log`)
    expect(result.stderr).toContain(`sources-${key}-12.log`)
  }
  expect(result.stderr).toContain('compatibility.json missing')
})

it('rejects reports for another candidate even when every evidence file exists', () => {
  const input = join(dir, 'stale-candidate')
  mkdirSync(input)
  const stale = JSON.stringify({ sha256: '0'.repeat(64), result: 'pass' })
  for (const key of hostKeys) {
    for (const profile of ['web', 'desktop']) {
      const path = join(input, `${profile}-${key}`)
      mkdirSync(path)
      writeFileSync(join(path, 'report.json'), stale)
    }
    writeFileSync(join(input, `boundaries-${key}.json`), stale)
    writeFileSync(join(input, `profiles-${key}.jsonl`), stale)
    for (const major of [11, 12]) writeFileSync(join(input, `sources-${key}-${major}.log`), 'PASS')
  }
  writeFileSync(join(input, 'compatibility.json'), stale)
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('compatibility.json failed')
  for (const key of hostKeys) {
    expect(result.stderr).toContain(`web-${key}/report.json`)
    expect(result.stderr).toContain(`desktop-${key}/report.json`)
    expect(result.stderr).toContain(`boundaries-${key}.json`)
    expect(result.stderr).toContain(`profiles-${key}.jsonl`)
    expect(result.stderr).toContain(`sources-${key}-11.log`)
    expect(result.stderr).toContain(`sources-${key}-12.log`)
  }
})

it('accepts a Web report that omits the Desktop app version', () => {
  const input = join(dir, 'web-only')
  writeWebReport(input, 'rc4', hostAnchors.rc4.version, stepsFor('web', 'rc4'))
  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('desktop-rc4/report.json missing')
  expect(result.stderr).not.toContain('web-rc4/report.json')
})

it.each(['member-chat', 'tell-delivered', 'member-control'])(
  'rejects a passing Web report without the %s check',
  (missing) => {
    const input = join(dir, 'incomplete-' + missing)
    writeWebReport(
      input,
      'rc4',
      hostAnchors.rc4.version,
      stepsFor('web', 'rc4').filter((step) => step !== missing),
    )
    const result = run(input)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('web-rc4/report.json failed')
  },
)

it('requires ordered steps, matching runtimes, pinned host revisions, service transitions, read-only transport and dual-anchor compatibility', () => {
  const input = join(dir, 'contradictions')
  writeCompleteEvidence(input)
  const profileRowCount = hostKeys.reduce((total, key) => {
    const lines = readFileSync(join(input, `profiles-${key}.jsonl`), 'utf8')
      .trim()
      .split('\n')
    return total + lines.length
  }, 0)
  expect(profileRowCount).toBe(12)
  const valid = run(input)
  expect(valid.status, valid.stderr).toBe(0)

  const desktopPath = join(input, 'desktop-rc4/report.json')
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
    expect(rejected.stderr).toContain('desktop-rc4/report.json failed')
  }
  writeFileSync(desktopPath, original.replace(hostAnchors.rc4.revision, 'f'.repeat(40)))
  expect(run(input).stderr).toContain('desktop-rc4/report.json failed')
  for (const missing of [
    '"GET /api/agy-swarm/stage/content 206",',
    '"GET /api/agy-swarm/tasks 200",',
    '"GET /api/agy-swarm/turns 200",',
    '"GET /api/agy-swarm/history 200",',
  ]) {
    writeFileSync(desktopPath, original.replace(missing, ''))
    expect(run(input).stderr).toContain('desktop-rc4/report.json failed')
  }
  writeFileSync(
    desktopPath,
    original.replace(
      'GET /api/agy-swarm/stage/content 206',
      'GET /api/agy-swarm/stage/content 200',
    ),
  )
  expect(run(input).stderr).toContain('desktop-rc4/report.json failed')
  writeFileSync(desktopPath, original)

  const damaged = {
    'profiles-rc3.jsonl': ['"sdk-preset"', '"sdk-missing"'],
    'profiles-rc4.jsonl': ['"storageBackend":"jsonl"', '"storageBackend":"unknown"'],
    'web-rc3/report.json': ['"panel-waiting"', '"panel-absent"'],
    'web-rc4/report.json': [hostAnchors.rc4.revision, 'f'.repeat(40)],
    'desktop-rc4/report.json': ['"panel-history"', '"panel-skipped"'],
    'boundaries-rc4.json': ['"sandboxBackend": "landlock"', '"sandboxBackend": "seatbelt"'],
    'compatibility.json': ['"exempted": false', '"exempted": true'],
    'sources-rc3-11.log': ['11.28.5', '11.28.4'],
    'sources-rc4-12.log': ['12.29.0', '12.28.0'],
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

it('rejects compatibility reports with stale rejected versions, missing anchor hosts, runtime-inactive activation, or conflated peer checks', () => {
  interface MutableCompatibilityReport {
    results: {
      dsh: string
      dshRangeSatisfied: boolean
      peerCheck: { includePrerelease: boolean; passed: boolean }
      runtime: { line: string; hostActive: boolean; clientActive: boolean }
      rejected: {
        runtimeVersion: string
        dshRangeSatisfied: boolean
        peerRangeSatisfied: boolean
      }[]
      runtimeInactive: {
        runtimeVersion: string
        dshRangeSatisfied: boolean
        installerAdmitted: boolean
        peerRangeSatisfied: boolean
        hostActive: boolean
        clientActive: boolean
      }[]
      peers: Record<string, string>
    }[]
  }
  const cases: { name: string; mutate: (report: MutableCompatibilityReport) => void }[] = [
    {
      name: 'stale-rejected-040-rc1',
      mutate: (report) => {
        const rc3 = report.results[0]
        if (!rc3?.rejected[1]) throw new Error('Missing rejected fixture')
        rc3.rejected[1].runtimeVersion = '0.4.0-rc.1'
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
        report.results = report.results.filter((host) => host.dsh !== hostAnchors.rc3.version)
      },
    },
    {
      name: 'missing-rc4-host',
      mutate: (report) => {
        report.results = report.results.filter((host) => host.dsh !== hostAnchors.rc4.version)
      },
    },
    {
      name: 'missing-session-store-on-rc4',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        if (!rc4) throw new Error('Missing rc4 host fixture')
        delete rc4.peers['@deepseek-ai/dsh-session-store']
      },
    },
    {
      name: 'out-of-range-schemastery',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        if (!rc4) throw new Error('Missing rc4 host fixture')
        rc4.peers['@deepseek-ai/schemastery'] = '3.19.0'
      },
    },
    {
      name: 'mismatched-lockstep-peer',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        if (!rc4) throw new Error('Missing rc4 host fixture')
        rc4.peers['@deepseek-ai/dsh-agent'] = hostAnchors.rc3.version
      },
    },
    {
      name: 'conflated-peer-prerelease-flag',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        if (!rc4) throw new Error('Missing rc4 host fixture')
        rc4.peerCheck.includePrerelease = true
      },
    },
    {
      name: 'wrong-runtime-provider-line',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        if (!rc4) throw new Error('Missing rc4 host fixture')
        rc4.runtime.line = '0.3'
      },
    },
    {
      name: 'runtime-inactive-041-rc1-activated-host',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        const probe = rc4?.runtimeInactive.find((entry) => entry.runtimeVersion === '0.4.1-rc.1')
        if (!probe) throw new Error('Missing 0.4.1-rc.1 fixture')
        probe.hostActive = true
      },
    },
    {
      name: 'runtime-inactive-preview-activated-client',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        const probe = rc4?.runtimeInactive.find(
          (entry) => entry.runtimeVersion === '0.4.0-rc.1.preview',
        )
        if (!probe) throw new Error('Missing 0.4.0-rc.1.preview fixture')
        probe.clientActive = true
      },
    },
    {
      name: 'runtime-inactive-041-rc1-wrong-peer-satisfaction',
      mutate: (report) => {
        const rc4 = report.results.find((host) => host.dsh === hostAnchors.rc4.version)
        const probe = rc4?.runtimeInactive.find((entry) => entry.runtimeVersion === '0.4.1-rc.1')
        if (!probe) throw new Error('Missing 0.4.1-rc.1 fixture')
        probe.peerRangeSatisfied = true
      },
    },
    {
      name: 'missing-runtime-inactive-preview',
      mutate: (report) => {
        const rc3 = report.results.find((host) => host.dsh === hostAnchors.rc3.version)
        if (!rc3) throw new Error('Missing rc3 host fixture')
        rc3.runtimeInactive = rc3.runtimeInactive.filter(
          (entry) => entry.runtimeVersion !== '0.4.0-rc.1.preview',
        )
      },
    },
  ]
  const compatSchema = z.looseObject({
    results: z.array(
      z.looseObject({
        dsh: z.string(),
        dshRangeSatisfied: z.boolean(),
        peerCheck: z.looseObject({ includePrerelease: z.boolean(), passed: z.boolean() }),
        runtime: z.looseObject({
          line: z.string(),
          hostActive: z.boolean(),
          clientActive: z.boolean(),
        }),
        rejected: z.array(
          z.looseObject({
            runtimeVersion: z.string(),
            dshRangeSatisfied: z.boolean(),
            peerRangeSatisfied: z.boolean(),
          }),
        ),
        runtimeInactive: z.array(
          z.looseObject({
            runtimeVersion: z.string(),
            dshRangeSatisfied: z.boolean(),
            installerAdmitted: z.boolean(),
            peerRangeSatisfied: z.boolean(),
            hostActive: z.boolean(),
            clientActive: z.boolean(),
          }),
        ),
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
}, 20_000)

it('qualifies all 12 cross-platform client reports and rejects missing or mismatched OS reports', () => {
  const full = join(dir, 'cross-platform-full')
  writeCompleteEvidence(full, true)
  const ok = run(full, archive, '--cross-platform')
  expect(ok.status, ok.stderr).toBe(0)
  z.looseObject({ mode: z.literal('local dry run'), clients: z.literal(12) }).parse(
    JSON.parse(ok.stdout),
  )

  const macosRc3 = join(full, 'macos', 'web-rc3', 'report.json')
  writeFileSync(macosRc3, readFileSync(macosRc3, 'utf8').replace('"panel-done"', '"panel-missing"'))
  const windowsRc4 = join(full, 'windows', 'desktop-rc4', 'report.json')
  writeFileSync(windowsRc4, readFileSync(windowsRc4, 'utf8').replace('win32-x64', 'linux-x64'))
  const windowsBoundRc4 = join(full, 'windows', 'boundaries-rc4.json')
  const windowsBoundRc3 = join(full, 'windows', 'boundaries-rc3.json')
  writeFileSync(
    windowsBoundRc3,
    readFileSync(windowsBoundRc3, 'utf8').replace('"shellTool": "pwsh"', '"shellTool": "bash"'),
  )
  const linuxBoundRc4 = join(full, 'boundaries-rc4.json')
  writeFileSync(
    linuxBoundRc4,
    readFileSync(linuxBoundRc4, 'utf8').replace(
      '"allowedWorktreeShellWrite": true',
      '"allowedWorktreeShellWrite": false',
    ),
  )
  writeFileSync(
    windowsBoundRc4,
    readFileSync(windowsBoundRc4, 'utf8').replace(
      '"extraRootSubprocessAllowed": false',
      '"extraRootSubprocessAllowed": true',
    ),
  )
  const faulted = run(full, archive, '--cross-platform')
  expect(faulted.status).toBe(1)
  expect(faulted.stderr).toContain('macos/web-rc3/report.json failed')
  expect(faulted.stderr).toContain('windows/desktop-rc4/report.json failed')
  expect(faulted.stderr).toContain('windows/boundaries-rc3.json failed')
  expect(faulted.stderr).toMatch(/^(?:BLOCKED )?boundaries-rc4\.json failed/m)
  expect(faulted.stderr).toContain('windows/boundaries-rc4.json failed')
  expect(faulted.stderr).not.toContain('web-rc3/report.json missing')
  expect(faulted.stderr).not.toContain('macos/desktop-rc4/report.json')

  const partial = join(dir, 'cross-platform-partial')
  writeWebReport(
    join(partial, 'macos'),
    'rc4',
    hostAnchors.rc4.version,
    stepsFor('web', 'rc4'),
    'darwin-arm64',
  )
  writeWebReport(
    join(partial, 'windows'),
    'rc4',
    hostAnchors.rc4.version,
    stepsFor('web', 'rc4'),
    'linux-x64',
  )
  const result = run(partial, archive, '--cross-platform')
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('windows/web-rc4/report.json failed')
  expect(result.stderr).toContain('macos/desktop-rc4/report.json missing')
  expect(result.stderr).toContain('windows/desktop-rc4/report.json missing')
  expect(result.stderr).toContain('web-rc3/report.json missing')
  expect(result.stderr).not.toContain('macos/web-rc4/report.json')
}, 20_000)

function rejectStaleDigest(relPath: string, row = 0) {
  const candidate = currentCandidate()
  const wrongSha = candidate.sha256.startsWith('0')
    ? '1' + candidate.sha256.slice(1)
    : '0' + candidate.sha256.slice(1)
  const input = mkdtempSync(join(dir, 'sha-'))
  writeCompleteEvidence(input, true)
  const targetPath = join(input, relPath)
  const original = readFileSync(targetPath, 'utf8')
  const lines = relPath.endsWith('.jsonl') ? original.split('\n') : [original]
  const location = relPath + ' row ' + (row + 1)
  const line = lines[row]
  if (!line) throw new Error('Missing evidence in ' + location)
  expect(line, location).toContain(candidate.sha256)
  lines[row] = line.replace(candidate.sha256, wrongSha)
  writeFileSync(targetPath, lines.join('\n'))
  const result = run(input, archive, '--cross-platform')
  expect(result.status, location).toBe(1)
  expect(result.stderr, location).toContain(relPath + ' failed')
}

it('enforces identical candidate archive SHA-256 independently across every report file', () => {
  rejectStaleDigest('compatibility.json')
  for (const key of hostKeys) {
    for (const prefix of ['', 'macos/', 'windows/']) {
      rejectStaleDigest(`${prefix}web-${key}/report.json`)
      rejectStaleDigest(`${prefix}desktop-${key}/report.json`)
      rejectStaleDigest(`${prefix}boundaries-${key}.json`)
    }
    rejectStaleDigest(`profiles-${key}.jsonl`)
    for (const major of [11, 12]) rejectStaleDigest(`sources-${key}-${major}.log`)
  }
}, 20_000)

it.each(hostKeys)(
  'checks the archive digest after the first %s profile row',
  (key) => {
    for (let row = 1; row < 6; row++) rejectStaleDigest(`profiles-${key}.jsonl`, row)
  },
  20_000,
)

it.each([
  { fault: 'out-of-order', frames: ['snapshot #9', 'message #5', 'message #10', 'message #12'] },
  { fault: 'missing', frames: ['message #5', 'snapshot #9', 'message #12'] },
  {
    fault: 'duplicate',
    frames: ['message #5', 'snapshot #9', 'message #10', 'message #10', 'message #12'],
  },
])('rejects $fault Desktop event frames', ({ frames }) => {
  const input = mkdtempSync(join(dir, 'events-'))
  writeCompleteEvidence(input)
  const file = 'desktop-rc4/report.json'
  const path = join(input, file)
  const report = z
    .looseObject({ frames: z.array(z.string()) })
    .parse(JSON.parse(readFileSync(path, 'utf8')))
  writeFileSync(path, JSON.stringify({ ...report, frames }))

  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(file + ' failed')
})

it.each([
  { phase: 'loaded', core: true },
  { phase: 'restored', core: false },
])('rejects the wrong core service state in a $phase profile', ({ phase, core }) => {
  const input = join(dir, `services-${phase}`)
  writeCompleteEvidence(input)
  const file = 'profiles-rc4.jsonl'
  const path = join(input, file)
  const original = readFileSync(path, 'utf8')
  const damaged = original.replace(`"core":${core}`, `"core":${!core}`)
  expect(damaged).not.toBe(original)
  writeFileSync(path, damaged)

  const result = run(input)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(`${file} failed`)
})
