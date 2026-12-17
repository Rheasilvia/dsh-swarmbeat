import { deepStrictEqual, ok } from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { z } from 'zod'

const DEFAULT_DSH_CLI_VERSION = '0.3.0-rc.3'
const DEFAULT_DSH_HOME_DIR = '.dsh-dev'
const DSH_CLI_ALLOW_BUILDS = [
  '@deepseek-ai/dsh-subprocess-local',
  'koffi',
  'node-pty',
  'protobufjs',
] as const
const HOST_ENTRIES = ['dsh-swarmbeat', 'dsh-swarmbeat/tools', 'dsh-swarmbeat/commands'] as const

interface DshInvocation {
  readonly command: string
  readonly prefixArgs: readonly string[]
  readonly modeLabel: string
}

function resolveDshHome(pluginRoot: string): string {
  const configured = process.env['DSH_HOME']?.trim()
  if (configured !== undefined && configured.length > 0) {
    return resolve(pluginRoot, configured)
  }
  return resolve(pluginRoot, DEFAULT_DSH_HOME_DIR)
}

function resolveDshRepoDir(pluginRoot: string): string | null {
  const configured = process.env['DSH_REPO_DIR']?.trim()
  if (configured === undefined || configured.length === 0) {
    return null
  }
  const repoDir = resolve(pluginRoot, configured)
  const missing: string[] = []
  if (!existsSync(join(repoDir, 'package.json'))) {
    missing.push('package.json')
  }
  if (!existsSync(join(repoDir, 'node_modules'))) {
    missing.push('node_modules')
  }
  if (!existsSync(join(repoDir, 'apps', 'web', 'dist'))) {
    missing.push('apps/web/dist')
  }
  if (missing.length > 0) {
    throw new Error(
      `DSH_REPO_DIR (${repoDir}) is missing ${missing.join(', ')}. Run "pnpm install && pnpm run build:artifacts" in ${repoDir} first.`,
    )
  }
  return repoDir
}

function resolveDshInvocation(repoDir: string | null): DshInvocation {
  if (repoDir !== null) {
    return {
      command: 'pnpm',
      prefixArgs: ['--dir', repoDir, 'dsh'],
      modeLabel: `source (${repoDir})`,
    }
  }
  const configuredBin = process.env['DSH_BIN']?.trim()
  if (configuredBin !== undefined && configuredBin.length > 0) {
    const resolvedBin = resolve(configuredBin)
    if (!existsSync(resolvedBin)) {
      throw new Error(`DSH_BIN (${resolvedBin}) does not exist.`)
    }
    return {
      command: resolvedBin,
      prefixArgs: [],
      modeLabel: `binary (${resolvedBin})`,
    }
  }
  const configuredVersion = process.env['DSH_CLI_VERSION']?.trim()
  const cliVersion =
    configuredVersion !== undefined && configuredVersion.length > 0
      ? configuredVersion
      : DEFAULT_DSH_CLI_VERSION
  return {
    command: 'pnpm',
    prefixArgs: [
      'dlx',
      ...DSH_CLI_ALLOW_BUILDS.map((pkg) => `--allow-build=${pkg}`),
      `--package=@deepseek-ai/dsh@${cliVersion}`,
      'dsh',
    ],
    modeLabel: `npm (@deepseek-ai/dsh@${cliVersion})`,
  }
}

function withDshHomeEnv(dshHome: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    DSH_HOME: dshHome,
  }
}

function stripLeadingDashDash(args: readonly string[]): string[] {
  if (args[0] === '--') {
    return args.slice(1)
  }
  return [...args]
}

function runCommandSync(options: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly captureStdout: boolean
}): string {
  const result = spawnSync(options.command, [...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdio: options.captureStdout ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    encoding: 'utf8',
    shell: process.platform === 'win32',
  })
  if (result.error !== undefined) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(
      `Command failed (${String(result.status ?? 'signal')}): ${options.command} ${options.args.join(' ')}`,
    )
  }
  return typeof result.stdout === 'string' ? result.stdout : ''
}

function runInteractive(options: {
  readonly command: string
  readonly args: readonly string[]
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
}): Promise<number> {
  return new Promise((resolveExit, rejectError) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })

    const forwardSigint = (): void => {
      child.kill('SIGINT')
    }
    const forwardSigterm = (): void => {
      child.kill('SIGTERM')
    }

    process.on('SIGINT', forwardSigint)
    process.on('SIGTERM', forwardSigterm)

    const cleanup = (): void => {
      process.off('SIGINT', forwardSigint)
      process.off('SIGTERM', forwardSigterm)
    }

    child.on('error', (error) => {
      cleanup()
      rejectError(error)
    })

    child.on('close', (code, signal) => {
      cleanup()
      if (signal === 'SIGINT') {
        resolveExit(130)
        return
      }
      if (signal !== null) {
        resolveExit(1)
        return
      }
      resolveExit(code ?? 0)
    })
  })
}

function assertSwarmRowsInDumpConfig(dumpOutput: string): void {
  const rows = dumpOutput.split(/\r?\n/).map((line) => line.trim())
  for (const entry of HOST_ENTRIES) {
    const matches = rows.filter((row) => row === `name: ${entry}` || row === `name: '${entry}'`)
    deepStrictEqual(matches.length, 1, `Expected one ${entry} in dsh web --dump-config`)
  }
}

function verifyBundleImports(file: string, seen: Set<string>): void {
  if (seen.has(file)) return
  seen.add(file)
  const source = readFileSync(file, 'utf8')
  ok(source.length > 0, `Empty bundle file: ${file}`)
  for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
    if (fileName.startsWith('./') || fileName.startsWith('../')) {
      verifyBundleImports(resolve(dirname(file), fileName), seen)
    }
  }
}

function verifyInstalledBundle(dshHome: string): void {
  const web = createRequire(join(dshHome, 'profiles/web/package.json'))
  const manifest = web.resolve('dsh-swarmbeat/package.json')
  const root = dirname(manifest)
  const pkg = z
    .object({
      name: z.literal('dsh-swarmbeat'),
      version: z.string(),
      icon: z.string(),
      exports: z.record(z.string(), z.unknown()),
    })
    .parse(JSON.parse(readFileSync(manifest, 'utf8')))
  const checkedFiles = new Set<string>()
  for (const entry of [...HOST_ENTRIES, 'dsh-swarmbeat/client']) {
    const subpath = entry.replace(pkg.name, '.')
    const { types } = z.object({ types: z.string() }).parse(pkg.exports[subpath])
    ok(readFileSync(join(root, types)).length > 0)
    verifyBundleImports(web.resolve(entry), checkedFiles)
  }
  for (const entry of HOST_ENTRIES) {
    for (const lang of ['en', 'zh']) {
      const metadata = z
        .object({
          meta: z.object({
            title: z.string().min(1),
            description: z.string().min(1),
            detail: z.string().optional(),
          }),
        })
        .parse(JSON.parse(readFileSync(web.resolve(`${entry}/locale/${lang}.json`), 'utf8'))).meta
      if (entry === pkg.name) {
        const detail = metadata.detail
        ok(detail, `Missing ${lang} plugin detail`)
        const guide = readFileSync(join(root, detail), 'utf8')
        ok(
          guide.includes('/swarmit') && guide.includes(lang === 'zh' ? '根会话' : 'root session'),
          `Missing ${lang} activation guide in ${detail}`,
        )
      }
    }
  }
  ok(readFileSync(join(root, pkg.icon)).length > 0)
  ok(readFileSync(web.resolve('dsh-swarmbeat/cordis.patch.yml')).length > 0)
  const registrations: string[] = []
  const load = ({ id }: { readonly id: string }) => registrations.push(id)
  runInNewContext(readFileSync(web.resolve('dsh-swarmbeat/client'), 'utf8'), {
    window: { __ModuleLoader__: { load } },
  })
  deepStrictEqual(registrations, [pkg.name])
  process.stdout.write(
    `Verified ${pkg.name}@${pkg.version} entries, declarations, locales, icon, patch and client registration\n`,
  )
}

function runLink(pluginRoot: string, rawArgs: readonly string[]): void {
  const args = stripLeadingDashDash(rawArgs)
  const skipBuild = args.includes('--skip-build')
  const dshHome = resolveDshHome(pluginRoot)
  const repoDir = resolveDshRepoDir(pluginRoot)
  const invocation = resolveDshInvocation(repoDir)
  const env = withDshHomeEnv(dshHome)

  if (!skipBuild) {
    runCommandSync({
      command: 'pnpm',
      args: ['run', 'build'],
      cwd: pluginRoot,
      env: process.env,
      captureStdout: false,
    })
  }

  mkdirSync(dshHome, { recursive: true })

  runCommandSync({
    command: invocation.command,
    args: [...invocation.prefixArgs, 'plugin', '--profile', 'web', 'add', pluginRoot],
    cwd: pluginRoot,
    env,
    captureStdout: false,
  })

  const dumpOutput = runCommandSync({
    command: invocation.command,
    args: [...invocation.prefixArgs, 'web', '--dump-config'],
    cwd: pluginRoot,
    env,
    captureStdout: true,
  })
  assertSwarmRowsInDumpConfig(dumpOutput)

  process.stdout.write(
    `dev:dsh:link complete\n  mode: ${invocation.modeLabel}\n  DSH_HOME: ${dshHome}\n  credentials: set LLM API keys in ${join(dshHome, '.env')} or shell env before running "pnpm run dev:dsh:web"\n`,
  )
}

async function runWeb(pluginRoot: string, rawArgs: readonly string[]): Promise<number> {
  const args = stripLeadingDashDash(rawArgs)
  const useDevWeb = args.includes('--dev-web')
  const hasOpen = args.includes('--open')
  const hasNoOpen = args.includes('--no-open')
  const hasBuild = args.includes('--build')
  const hasSkipBuild = args.includes('--skip-build')

  const dshHome = resolveDshHome(pluginRoot)
  const webProfileManifest = join(dshHome, 'profiles', 'web', 'package.json')
  if (!existsSync(webProfileManifest)) {
    throw new Error(
      `No linked web profile found at ${webProfileManifest}. Run "pnpm run dev:dsh:link" first.`,
    )
  }

  const repoDir = resolveDshRepoDir(pluginRoot)
  const env = withDshHomeEnv(dshHome)

  const appArgs = args.filter((arg) => arg !== '--dev-web' && arg !== '--open' && arg !== '--build')
  if (!hasOpen && !hasNoOpen) {
    appArgs.push('--no-open')
  }

  if (useDevWeb) {
    if (repoDir === null) {
      throw new Error(
        '--dev-web requires DSH_REPO_DIR pointing to a deepseek-harness source checkout.',
      )
    }
    const devWebArgs = [...appArgs]
    if (!hasBuild && !hasSkipBuild) {
      devWebArgs.unshift('--skip-build')
    }
    return runInteractive({
      command: 'pnpm',
      args: ['--dir', repoDir, 'run', 'dev:web', '--', ...devWebArgs],
      cwd: pluginRoot,
      env,
    })
  }

  const invocation = resolveDshInvocation(repoDir)
  return runInteractive({
    command: invocation.command,
    args: [...invocation.prefixArgs, 'web', ...appArgs],
    cwd: pluginRoot,
    env,
  })
}

function runPackSmoke(pluginRoot: string, archive?: string): void {
  const repoDir = resolveDshRepoDir(pluginRoot)
  const invocation = resolveDshInvocation(repoDir)
  const tmpRoot = mkdtempSync(join(tmpdir(), 'dsh-swarmbeat-pack-smoke-'))
  const packDir = join(tmpRoot, 'pack')
  const smokeHome = join(tmpRoot, 'dsh-home')
  mkdirSync(packDir, { recursive: true })
  mkdirSync(smokeHome, { recursive: true })

  try {
    let tarballPath: string
    if (archive !== undefined) {
      tarballPath = resolve(archive)
      ok(archive.endsWith('.tgz') && existsSync(tarballPath), 'Expected a local .tgz archive')
    } else {
      runCommandSync({
        command: 'pnpm',
        args: ['run', 'build'],
        cwd: pluginRoot,
        env: process.env,
        captureStdout: false,
      })

      runCommandSync({
        command: 'pnpm',
        args: ['--config.ignore-scripts=true', 'pack', '--pack-destination', packDir],
        cwd: pluginRoot,
        env: process.env,
        captureStdout: false,
      })

      const tarballName = readdirSync(packDir).find((entry) => entry.endsWith('.tgz'))
      if (tarballName === undefined) {
        throw new Error(`pnpm pack did not emit a .tgz archive in ${packDir}`)
      }
      tarballPath = join(packDir, tarballName)
    }
    const env = withDshHomeEnv(smokeHome)

    runCommandSync({
      command: invocation.command,
      args: [...invocation.prefixArgs, 'plugin', '--profile', 'web', 'add', tarballPath],
      cwd: pluginRoot,
      env,
      captureStdout: false,
    })

    const dumpOutput = runCommandSync({
      command: invocation.command,
      args: [...invocation.prefixArgs, 'web', '--dump-config'],
      cwd: pluginRoot,
      env,
      captureStdout: true,
    })
    assertSwarmRowsInDumpConfig(dumpOutput)
    verifyInstalledBundle(smokeHome)

    process.stdout.write(
      `test:pack-smoke passed (${basename(tarballPath)}, mode: ${invocation.modeLabel})\n`,
    )
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  const pluginRoot = resolve(import.meta.dirname, '..')
  const subcommand = process.argv[2]
  const extraArgs = process.argv.slice(3)

  switch (subcommand) {
    case 'link':
      runLink(pluginRoot, extraArgs)
      return
    case 'web': {
      const code = await runWeb(pluginRoot, extraArgs)
      if (code !== 0) {
        process.exitCode = code
      }
      return
    }
    case 'pack-smoke': {
      const args = stripLeadingDashDash(extraArgs)
      ok(args.length <= 1, 'Expected at most one archive')
      runPackSmoke(pluginRoot, args[0])
      return
    }
    default:
      process.stderr.write('Usage: tsx scripts/dsh-dev.ts <link|web|pack-smoke> [args...]\n')
      process.exitCode = 1
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
