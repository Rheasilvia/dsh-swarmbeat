import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { runDualAnchorBoundariesSuite } from './boundaries.ts'
import { runDualAnchorForkSuite } from './forks.ts'
import { runLoaderAndAdmissionSuite } from './loader.ts'
import type { AnchorTarget, CheckRecord, LowerBoundTarget } from './types.ts'
import { runBackendUpgradeSuite } from './upgrade-backend.ts'
import { runDesktopUpgradeCheck } from './upgrade-desktop.ts'
import { runWebUpgradeCheck } from './upgrade-web.ts'

type SuiteName = 'loader' | 'forks' | 'boundaries' | 'upgrade'

function parseArgs(argv: readonly string[]): ReadonlyMap<string, string> {
  const args = new Map<string, string>()
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    const value = argv[i + 1]
    if (
      key !== undefined &&
      key.startsWith('--') &&
      value !== undefined &&
      !value.startsWith('--')
    ) {
      args.set(key.slice(2), value)
      i += 1
    }
  }
  return args
}

function requireArg(args: ReadonlyMap<string, string>, name: string): string {
  const value = args.get(name)
  assert(value !== undefined && value.length > 0, `Missing required flag --${name}`)
  return value
}

function readPackageVersion(modulesDir: string): string {
  const pkg = JSON.parse(
    readFileSync(join(modulesDir, '@deepseek-ai/dsh/package.json'), 'utf8'),
  ) as { readonly version?: string }
  assert(typeof pkg.version === 'string' && pkg.version.length > 0)
  return pkg.version
}

function readGitHead(repoDir: string, fallback: string): string {
  try {
    return execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  } catch {
    return fallback
  }
}

function writeSuiteReport(
  outputDir: string,
  fileName: string,
  meta: Record<string, unknown>,
  checks: readonly CheckRecord[],
): void {
  const passed = checks.filter((c) => c.status === 'pass').length
  const failed = checks.length - passed
  const payload = {
    ...meta,
    result: failed === 0 ? 'pass' : 'fail',
    passed,
    failed,
    total: checks.length,
    checks,
    completedAt: new Date().toISOString(),
  }
  writeFileSync(join(outputDir, fileName), JSON.stringify(payload, null, 2) + '\n')
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const archivePath = resolve(requireArg(args, 'archive'))
  const outputDir = resolve(requireArg(args, 'out'))
  const revision = requireArg(args, 'revision')
  const requestedSuites = (args.get('suites') ?? 'loader,forks,boundaries,upgrade')
    .split(',')
    .map((s) => s.trim())
    .filter(
      (s): s is SuiteName =>
        s === 'loader' || s === 'forks' || s === 'boundaries' || s === 'upgrade',
    )
  assert(requestedSuites.length > 0, 'No valid suites selected')

  mkdirSync(outputDir, { recursive: true })
  const sha256 = createHash('sha256').update(readFileSync(archivePath)).digest('hex')
  const sandboxBackend =
    platform() === 'darwin'
      ? 'seatbelt'
      : platform() === 'linux'
        ? 'landlock'
        : platform() === 'win32'
          ? 'windows-acl'
          : platform()

  const singleKey = args.get('anchor-key')
  if (singleKey !== undefined) {
    assert(singleKey === 'rc3' || singleKey === 'rc4', `Unsupported anchor key: ${singleKey}`)
    assert.deepEqual(requestedSuites, ['boundaries'], 'Single-anchor mode supports boundaries only')
    const singleModulesDir = resolve(requireArg(args, 'anchor-modules'))
    const singleLine = requireArg(args, 'anchor-line')
    assert(singleLine === '0.3' || singleLine === '0.4', `Unsupported anchor line: ${singleLine}`)
    const singleRevision = requireArg(args, 'anchor-revision')
    const anchor: AnchorTarget = {
      key: singleKey,
      line: singleLine,
      version: readPackageVersion(singleModulesDir),
      revision: singleRevision,
      modulesDir: singleModulesDir,
      cliBin: '',
      sourceDir: '',
    }
    const checks = await runDualAnchorBoundariesSuite({ archivePath, anchors: [anchor] })
    writeSuiteReport(
      outputDir,
      `boundaries-${singleKey}.json`,
      {
        os: `${platform()}-${arch()}`,
        node: process.version,
        revision,
        hostRevision: anchor.revision,
        dsh: anchor.version,
        storageBackend: 'jsonl',
        sandboxBackend,
        sha256,
        suite: 'boundaries',
      },
      checks,
    )
    const failedCount = checks.filter((check) => check.status !== 'pass').length
    console.log(
      `PASS boundaries (${singleKey} / ${sandboxBackend}: ${String(checks.length - failedCount)}/${String(checks.length)} passed)`,
    )
    if (failedCount > 0) process.exitCode = 1
    return
  }

  const rc3ModulesDir = resolve(requireArg(args, 'rc3-modules'))
  const rc3CliBin = resolve(requireArg(args, 'rc3-cli'))
  const rc3SourceDir = resolve(requireArg(args, 'rc3-source'))
  const rc4ModulesDir = resolve(requireArg(args, 'rc4-modules'))
  const rc4CliBin = resolve(requireArg(args, 'rc4-cli'))
  const rc4SourceDir = resolve(requireArg(args, 'rc4-source'))
  const rc1ModulesDir = resolve(requireArg(args, 'rc1-modules'))
  const legacyV032ArchivePath = resolve(requireArg(args, 'legacy-v032-archive'))

  const rc3: AnchorTarget = {
    key: 'rc3',
    line: '0.3',
    version: readPackageVersion(rc3ModulesDir),
    revision: readGitHead(rc3SourceDir, '42235f1263a2e7bd2e07617d27f498dcbb77a261'),
    modulesDir: rc3ModulesDir,
    cliBin: rc3CliBin,
    sourceDir: rc3SourceDir,
  }
  const rc4: AnchorTarget = {
    key: 'rc4',
    line: '0.4',
    version: readPackageVersion(rc4ModulesDir),
    revision: readGitHead(rc4SourceDir, 'a27af8b2726eccfcbdbffc1c79b5100248bb81bc'),
    modulesDir: rc4ModulesDir,
    cliBin: rc4CliBin,
    sourceDir: rc4SourceDir,
  }
  const lowerBound: LowerBoundTarget = {
    version: readPackageVersion(rc1ModulesDir),
    revision: 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87',
    modulesDir: rc1ModulesDir,
  }

  const baseMeta = {
    os: `${platform()}-${arch()}`,
    node: process.version,
    revision,
    sha256,
    sandboxBackend,
    anchors: {
      lowerBound: { version: lowerBound.version, revision: lowerBound.revision },
      rc3: { version: rc3.version, revision: rc3.revision },
      rc4: { version: rc4.version, revision: rc4.revision },
    },
  }

  const allChecks: CheckRecord[] = []

  if (requestedSuites.includes('loader')) {
    console.log('Running dual-anchor loader & admission suite...')
    const checks = await runLoaderAndAdmissionSuite({
      archivePath,
      anchors: [rc3, rc4],
      lowerBound,
    })
    writeSuiteReport(outputDir, 'dual-anchor-loader.json', { ...baseMeta, suite: 'loader' }, checks)
    allChecks.push(...checks)
    console.log(`PASS loader (${String(checks.length)} checks)`)
  }

  if (requestedSuites.includes('forks')) {
    console.log('Running dual-anchor fork suite...')
    const checks = await runDualAnchorForkSuite({ archivePath, anchors: [rc3, rc4] })
    writeSuiteReport(outputDir, 'dual-anchor-forks.json', { ...baseMeta, suite: 'forks' }, checks)
    allChecks.push(...checks)
    console.log(`PASS forks (${String(checks.length)} checks)`)
  }

  if (requestedSuites.includes('boundaries')) {
    console.log('Running dual-anchor boundaries suite...')
    const checks = await runDualAnchorBoundariesSuite({ archivePath, anchors: [rc3, rc4] })
    writeSuiteReport(
      outputDir,
      'dual-anchor-boundaries.json',
      { ...baseMeta, suite: 'boundaries' },
      checks,
    )
    allChecks.push(...checks)
    console.log(`PASS boundaries (${String(checks.length)} checks)`)
  }

  if (requestedSuites.includes('upgrade')) {
    console.log(
      'Running dual-anchor in-place 0.3 -> 0.4 upgrade suite (backend + web + desktop)...',
    )
    const backendChecks = await runBackendUpgradeSuite({
      rc3,
      rc4,
      archivePath,
      legacyV032ArchivePath,
    })
    const webCheck = await runWebUpgradeCheck({ rc3, rc4, archivePath })
    const desktopCheck = await runDesktopUpgradeCheck({ rc3, rc4, archivePath })
    const checks = [...backendChecks, webCheck, desktopCheck]
    writeSuiteReport(
      outputDir,
      'dual-anchor-upgrade.json',
      { ...baseMeta, suite: 'upgrade' },
      checks,
    )
    allChecks.push(...checks)
    console.log(`PASS upgrade (${String(checks.length)} checks)`)
  }

  writeSuiteReport(
    outputDir,
    'dual-anchor-summary.json',
    { ...baseMeta, suite: 'all', suites: requestedSuites },
    allChecks,
  )
  const failedCount = allChecks.filter((check) => check.status !== 'pass').length
  console.log(
    `Dual-anchor suite complete: ${String(allChecks.length - failedCount)}/${String(allChecks.length)} passed`,
  )
  if (failedCount > 0) process.exitCode = 1
}

await main()
