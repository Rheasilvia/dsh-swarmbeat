import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { z } from 'zod'

const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

function assertNoLockstepDependencies(dependencies: Record<string, string> | undefined) {
  const forbidden = Object.keys(dependencies ?? {}).filter((name) =>
    name.startsWith('@deepseek-ai/dsh'),
  )
  assert.deepEqual(
    forbidden,
    [],
    `Forbidden @deepseek-ai/dsh* packages in dependencies (declare in peerDependencies instead): ${forbidden.join(', ')}`,
  )
}

function inventory(archive: string) {
  const tar = (...args: string[]) => execFileSync('tar', args, { encoding: 'utf8' }).trim()
  const entries = ['index', 'tools', 'commands', 'client']
  const files = [
    'package.json',
    'LICENSE',
    'README.md',
    'README.zh.md',
    'assets/icon.svg',
    'lib/prompts.br',
    'lib/providers/dsh-03.js',
    'lib/providers/dsh-04.js',
    'lib/providers/shared.js',
    'cordis.patch.yml',
    'docs/DETAIL.md',
    'docs/DETAIL.zh.md',
    ...['', 'tools/', 'commands/'].flatMap((dir) =>
      ['en', 'zh'].map((lang) => `locale/${dir}${lang}.json`),
    ),
    ...entries.flatMap((entry) => {
      const js = `lib/${entry}.js`
      const types = `lib/types/${entry === 'client' ? 'client/index' : entry}.d.ts`
      return [js, types]
    }),
  ].sort()
  assert.deepEqual(
    tar('-tzf', archive).split('\n').sort(),
    files.map((file) => 'package/' + file),
    'Unexpected archive contents',
  )
  assert(
    tar('-tvzf', archive)
      .split('\n')
      .every((entry) => entry.startsWith('-')),
    'Archive must contain only regular files',
  )
  for (const file of files) {
    if (file === 'package.json') continue
    const packed = execFileSync('tar', ['-xOzf', archive, 'package/' + file])
    assert(
      packed.length && packed.equals(readFileSync(file)),
      `Stale or empty archive file ${file}`,
    )
  }
  const manifestSchema = z.looseObject({
    name: z.literal('dsh-swarmbeat'),
    version: z.string(),
    dependencies: z.record(z.string(), z.string()).optional(),
    scripts: z.record(z.string(), z.string()),
  })
  const packedPkg = manifestSchema.parse(JSON.parse(tar('-xOzf', archive, 'package/package.json')))
  assertNoLockstepDependencies(packedPkg.dependencies)
  const pkg = manifestSchema.parse(JSON.parse(readFileSync('package.json', 'utf8')))
  assertNoLockstepDependencies(pkg.dependencies)
  delete pkg.scripts['prepare']
  assert.deepEqual(packedPkg, pkg, 'Unexpected packed manifest')
  return {
    name: pkg.name,
    version: pkg.version,
    revision: existsSync('.git')
      ? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
      : null,
    lockSha256: digest('pnpm-lock.yaml'),
    sha256: digest(archive),
    files,
  }
}

const anchors = {
  rc3: {
    version: '0.3.0-rc.5',
    revision: '42235f1263a2e7bd2e07617d27f498dcbb77a261',
    line: '0.3',
  },
  rc4: {
    version: '0.4.0-rc.1',
    revision: 'a27af8b2726eccfcbdbffc1c79b5100248bb81bc',
    line: '0.4',
  },
} as const
type AnchorKey = keyof typeof anchors
const anchorEntries = Object.entries(anchors) as ReadonlyArray<
  readonly [AnchorKey, (typeof anchors)[AnchorKey]]
>
const expectedRejected = ['0.2.2-rc.5', '0.5.0']
const expectedRuntimeInactive = [
  { runtimeVersion: '0.4.0-rc.1.preview', peerRangeSatisfied: true },
  { runtimeVersion: '0.4.1-rc.1', peerRangeSatisfied: false },
] as const

function verifyEvidence(
  dir: string,
  candidate: ReturnType<typeof inventory>,
  crossPlatform: boolean,
) {
  const failures: string[] = []
  function check(file: string, validate: (content: string) => void) {
    const path = resolve(dir, file)
    if (!existsSync(path)) {
      failures.push(`${file} missing`)
      return
    }
    try {
      validate(readFileSync(path, 'utf8').trim())
    } catch {
      failures.push(`${file} failed or does not match this candidate`)
    }
  }

  const sha256 = z.literal(candidate.sha256)
  const pluginVersion = z.literal(candidate.version)
  const manifest = z
    .object({
      engines: z.object({ node: z.string(), dsh: z.string() }),
      peerDependencies: z.record(z.string(), z.string()),
    })
    .parse(JSON.parse(readFileSync('package.json', 'utf8')))
  const { satisfies } = z
    .object({
      satisfies: z.function({
        input: [z.string(), z.string(), z.object({ includePrerelease: z.boolean() }).optional()],
        output: z.boolean(),
      }),
    })
    .parse(createRequire(import.meta.url)('semver'))
  const node = z.string().refine((version) => satisfies(version, manifest.engines.node))
  const dshPeerRanges = Object.entries(manifest.peerDependencies)
    .filter(([name]) => name.startsWith('@deepseek-ai/dsh-'))
    .map(([, range]) => range)
  const anchorByVersion = new Map<string, (typeof anchors)[AnchorKey]>(
    anchorEntries.map(([, anchor]) => [anchor.version, anchor]),
  )

  check('compatibility.json', (content) => {
    const range = z.literal(manifest.engines.dsh)
    const report = z
      .object({
        sha256,
        engines: range,
        results: z.array(
          z.object({
            dsh: z.string(),
            dshRangeSatisfied: z.literal(true),
            peerCheck: z.object({
              includePrerelease: z.literal(false),
              passed: z.literal(true),
            }),
            runtime: z.object({
              line: z.enum(['0.3', '0.4']),
              hostActive: z.literal(true),
              clientActive: z.literal(true),
            }),
            peers: z.record(z.string(), z.string()),
            rejected: z.array(
              z.object({
                name: z.literal(candidate.name),
                version: pluginVersion,
                exempted: z.literal(false),
                runtimeVersion: z.string(),
                requirements: z.object({ 'engines.dsh': range }),
                dshRangeSatisfied: z.literal(false),
                peerRangeSatisfied: z.literal(false),
              }),
            ),
            runtimeInactive: z.array(
              z.object({
                runtimeVersion: z.string(),
                dshRangeSatisfied: z.literal(true),
                installerAdmitted: z.literal(true),
                peerRangeSatisfied: z.boolean(),
                hostActive: z.literal(false),
                clientActive: z.literal(false),
              }),
            ),
          }),
        ),
      })
      .parse(JSON.parse(content))
    assert.deepEqual(
      report.results.map((host) => host.dsh).sort(),
      anchorEntries.map(([, anchor]) => anchor.version).sort(),
    )
    for (const { peers, dsh, runtime, rejected, runtimeInactive } of report.results) {
      const anchor = anchorByVersion.get(dsh)
      assert(anchor !== undefined)
      assert.equal(runtime.line, anchor.line)
      assert.equal(satisfies(dsh, manifest.engines.dsh, { includePrerelease: true }), true)
      assert.deepEqual(rejected.map((entry) => entry.runtimeVersion).sort(), expectedRejected)
      for (const entry of rejected) {
        assert.equal(
          satisfies(entry.runtimeVersion, manifest.engines.dsh, { includePrerelease: true }),
          false,
        )
        assert.equal(
          dshPeerRanges.every((req) => satisfies(entry.runtimeVersion, req)),
          false,
        )
      }
      const sortedInactive = [...runtimeInactive].sort((left, right) =>
        left.runtimeVersion < right.runtimeVersion
          ? -1
          : left.runtimeVersion > right.runtimeVersion
            ? 1
            : 0,
      )
      assert.deepEqual(
        sortedInactive.map(({ runtimeVersion, peerRangeSatisfied }) => ({
          runtimeVersion,
          peerRangeSatisfied,
        })),
        expectedRuntimeInactive,
      )
      for (const entry of sortedInactive) {
        assert.equal(
          satisfies(entry.runtimeVersion, manifest.engines.dsh, { includePrerelease: true }),
          true,
        )
        assert.equal(
          dshPeerRanges.every((req) => satisfies(entry.runtimeVersion, req)),
          entry.peerRangeSatisfied,
        )
      }
      for (const [name, requirement] of Object.entries(manifest.peerDependencies)) {
        const version = peers[name]
        assert(version !== undefined && satisfies(version, requirement))
        if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(version, dsh)
      }
    }
  })

  const launch = z.object({
    ready: z.literal(true),
    passed: z.literal(true),
    operation: z.literal(true),
    exit: z.literal(0),
    services: z.object({
      commands: z.boolean(),
      subagents: z.boolean(),
      sessions: z.literal(true),
      connection: z.boolean(),
      core: z.boolean(),
      idle: z.boolean(),
    }),
  })
  const platforms = [
    {
      prefix: '',
      os: z.literal('linux-x64'),
      sandboxBackend: z.literal('landlock'),
      expectSubprocessExtraRoot: true,
    },
    ...(crossPlatform
      ? [
          {
            prefix: 'macos/',
            os: z.enum(['darwin-arm64', 'darwin-x64']),
            sandboxBackend: z.literal('seatbelt'),
            expectSubprocessExtraRoot: true,
          },
          {
            prefix: 'windows/',
            os: z.literal('win32-x64'),
            sandboxBackend: z.literal('windows-acl'),
            expectSubprocessExtraRoot: false,
          },
        ]
      : []),
  ]
  const clients = platforms.flatMap((platform) =>
    ['web', 'desktop'].map((profile) => ({ ...platform, profile })),
  )
  for (const [key, anchor] of anchorEntries) {
    const dsh = anchor.version
    for (const { prefix, os, profile } of clients) {
      check(`${prefix}${profile}-${key}/report.json`, (content) => {
        const raw: unknown = JSON.parse(content)
        const report = z
          .object({
            sha256,
            revision: z.literal(candidate.revision),
            hostRevision: z.literal(anchor.revision),
            storageBackend: z.enum(['jsonl', 'sqlite']),
            profile: z.literal(profile),
            dsh: z.literal(dsh),
            os,
            plugin: z.object({ name: z.literal(candidate.name), version: pluginVersion }),
            result: z.literal('pass'),
            steps: z.array(z.string()),
          })
          .parse(raw)
        const required = [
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
          required.unshift('uninitialized', 'installed')
          required.push('read-only-events', 'uninstalled', 'cli-installed', 'web-unchanged')
          const { routes, frames } = z
            .object({
              desktop: z.literal(dsh),
              hostRevision: z.literal(anchor.revision),
              nodeVersion: node,
              pnpmVersion: z.literal('11.28.5'),
              install: z.literal('Electron Plugins and Desktop CLI, local .tgz'),
              model: z.literal('scripted HTTP loopback'),
              agent: z.string().includes('Electron/'),
              routes: z.array(z.string()),
              frames: z.array(z.string()),
            })
            .parse(raw)
          const requiredRoutes = [
            'events',
            'graph',
            'history',
            'messages',
            'snapshot',
            'stage',
            'stage/content',
            'tasks',
            'turns',
            'view',
          ].map(
            (route) =>
              'GET /api/agy-swarm/' + route + (route === 'stage/content' ? ' 206' : ' 200'),
          )
          const allowedProbeRoutes = new Set(['GET /api/agy-swarm/snapshot 404'])
          assert.deepEqual(
            [...routes].filter((route) => !allowedProbeRoutes.has(route)).sort(),
            requiredRoutes,
          )
          const events = ['message #5', 'snapshot #9', 'message #10', 'message #12']
          assert.deepEqual(
            frames.filter((frame) => events.includes(frame)),
            events,
          )
        } else {
          required.push('uninstalled')
          z.object({
            desktop: z.undefined().optional(),
            node,
            install: z.literal('CLI plugin --profile web add local .tgz'),
            model: z.literal('scripted loopback HTTP'),
            browser: z.string().min(1),
            pageErrors: z.array(z.never()),
          }).parse(raw)
        }
        assert.deepEqual(report.steps, required)
      })
    }
    for (const { prefix, os, sandboxBackend, expectSubprocessExtraRoot } of platforms) {
      check(`${prefix}boundaries-${key}.json`, (content) => {
        const parsed = z
          .object({
            sha256,
            revision: z.literal(candidate.revision),
            hostRevision: z.literal(anchor.revision),
            dsh: z.literal(dsh),
            storageBackend: z.enum(['jsonl', 'sqlite']),
            sandboxBackend,
            os,
            node,
            suite: z.literal('boundaries'),
            result: z.literal('pass'),
            failed: z.literal(0),
            passed: z.number().int().positive(),
            total: z.number().int().positive(),
            checks: z.array(
              z.object({
                id: z.string(),
                status: z.literal('pass'),
                evidence: z.record(z.string(), z.unknown()).optional(),
              }),
            ),
          })
          .parse(JSON.parse(content))
        assert.equal(parsed.passed, parsed.total)
        assert.equal(parsed.checks.length, parsed.total)
        const expectedExtraId = `boundaries.${key}.os-writable-roots-and-sandbox-backend`
        const extraCheck = parsed.checks.find((item) => item.id === expectedExtraId)
        assert(extraCheck !== undefined, `Missing ${expectedExtraId}`)
        assert.equal(extraCheck.evidence?.['extraRootFileToolAllowed'], true)
        assert.equal(extraCheck.evidence?.['extraRootSubprocessAllowed'], expectSubprocessExtraRoot)
        const worktree = parsed.checks.find(
          (item) => item.id === `boundaries.${key}.fs-seatbelt-symlink-and-deleted-worktree`,
        )
        assert.equal(
          worktree?.evidence?.['shellTool'],
          parsed.sandboxBackend === 'windows-acl' ? 'pwsh' : 'bash',
        )
        assert.equal(worktree?.evidence?.['allowedWorktreeFsWrite'], true)
        assert.equal(worktree?.evidence?.['allowedWorktreeShellWrite'], true)
        assert.equal(worktree?.evidence?.['repoUntouched'], true)
        assert(
          parsed.checks.some(
            (item) => item.id === `boundaries.${key}.quota-cancel-and-finish-reopen`,
          ),
        )
        if (anchor.line === '0.4') {
          assert(
            parsed.checks.some(
              (item) => item.id === `boundaries.${key}.local-only-remote-reject-and-danger-mode`,
            ),
          )
        }
      })
    }
    check(`profiles-${key}.jsonl`, (content) => {
      const row = z.object({
        sha256,
        revision: z.literal(candidate.revision),
        hostRevision: z.literal(anchor.revision),
        storageBackend: z.enum(['jsonl', 'sqlite']),
        pluginVersion,
        node,
        platform: z.literal('linux'),
        arch: z.literal('x64'),
        version: z.literal(dsh),
        profile: z.string(),
        install: z.literal(true),
        loaded: launch,
        remove: z.literal(true),
        restored: launch,
      })
      const profiles = content.split(/\r?\n/).map((line) => {
        const { profile, loaded, restored } = row.parse(JSON.parse(line))
        const services = {
          commands: profile !== 'sdk-minimal',
          subagents: profile !== 'sdk-minimal',
          sessions: true,
          connection: profile === 'sdk' || profile === 'sdk-preset',
        }
        assert.deepEqual(loaded.services, { ...services, core: true, idle: true })
        assert.deepEqual(restored.services, { ...services, core: false, idle: false })
        return profile
      })
      const expected = ['acp', 'custom', 'headless', 'sdk', 'sdk-minimal', 'sdk-preset']
      assert.deepEqual(profiles.sort(), expected)
    })
    for (const major of [11, 12]) {
      check(`sources-${key}-${major}.log`, (content) => {
        const lines = content.split(/\r?\n/)
        const pnpm = major === 11 ? '11.28.5' : '12.29.0'
        const runtime = /^linux\/x64 · Node (v\S+) · pnpm (\S+)$/.exec(lines[0] ?? '')
        assert.equal(runtime?.[2], pnpm)
        node.parse(runtime?.[1])
        assert.equal(lines[1], `Git ${candidate.revision} · archive SHA-256 ${candidate.sha256}`)
        for (const source of [
          'registry',
          'HTTP',
          'archive',
          'directory',
          'source DSH + directory',
          'Git',
        ]) {
          assert(lines.includes(`Testing ${source} with DSH ${dsh}`))
          assert(
            lines.includes(
              `PASS ${source} · ${candidate.name}@${candidate.version} · host, client module, remove, restart`,
            ),
          )
        }
      })
    }
  }
  if (!candidate.revision) failures.push('Run from the clean Git checkout that built this archive')
  if (failures.length) throw new Error(failures.join('\n'))
  return clients.length * anchorEntries.length
}

function main() {
  const [archive, mode, flag, ...extra] = process.argv.slice(2)
  const crossPlatform = flag === '--cross-platform'
  assert(!extra.length && (flag === undefined || (crossPlatform && mode !== '--inventory')))
  assert(
    archive && mode,
    'Usage: node scripts/release.ts ARCHIVE (--inventory | RESULTS_DIR [--cross-platform])',
  )
  const candidate = inventory(resolve(archive))
  const clients =
    mode === '--inventory' ? undefined : verifyEvidence(mode, candidate, crossPlatform)
  console.log(
    JSON.stringify(
      {
        mode: mode === '--inventory' ? 'inventory' : 'local dry run',
        ...candidate,
        ...(crossPlatform && { clients }),
      },
      null,
      2,
    ),
  )
}

try {
  main()
} catch (error) {
  console.error('BLOCKED', error instanceof Error ? error.message : 'Unexpected failure')
  process.exitCode = 1
}
