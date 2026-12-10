import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const DEFAULT_DSH_CLI_VERSION = '0.2.3-alpha.4'
const DEFAULT_DSH_HOME_DIR = '.dsh-dev'
const DSH_CLI_ALLOW_BUILDS = [
  '@deepseek-ai/dsh-subprocess-local',
  'koffi',
  'node-pty',
  'protobufjs',
] as const
const REQUIRED_DUMP_TOKENS = [
  'dsh-agy-swarm',
  'dsh-agy-swarm/tools',
  'dsh-agy-swarm/commands',
  'agy-swarm',
] as const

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
  const missing = REQUIRED_DUMP_TOKENS.filter((token) => !dumpOutput.includes(token))
  if (missing.length > 0) {
    throw new Error(
      `dsh web --dump-config did not include expected swarm bundle entries: ${missing.join(', ')}`,
    )
  }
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

function runPackSmoke(pluginRoot: string): void {
  const repoDir = resolveDshRepoDir(pluginRoot)
  const invocation = resolveDshInvocation(repoDir)
  const tmpRoot = mkdtempSync(join(tmpdir(), 'dsh-agy-swarm-pack-smoke-'))
  const packDir = join(tmpRoot, 'pack')
  const smokeHome = join(tmpRoot, 'dsh-home')
  mkdirSync(packDir, { recursive: true })
  mkdirSync(smokeHome, { recursive: true })

  try {
    runCommandSync({
      command: 'pnpm',
      args: ['run', 'build'],
      cwd: pluginRoot,
      env: process.env,
      captureStdout: false,
    })

    runCommandSync({
      command: 'pnpm',
      args: ['pack', '--pack-destination', packDir],
      cwd: pluginRoot,
      env: process.env,
      captureStdout: false,
    })

    const tarballName = readdirSync(packDir).find((entry) => entry.endsWith('.tgz'))
    if (tarballName === undefined) {
      throw new Error(`pnpm pack did not emit a .tgz archive in ${packDir}`)
    }
    const tarballPath = join(packDir, tarballName)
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

    process.stdout.write(`test:pack-smoke passed (${tarballName}, mode: ${invocation.modeLabel})\n`)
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
    case 'pack-smoke':
      runPackSmoke(pluginRoot)
      return
    default:
      process.stderr.write('Usage: tsx scripts/dsh-dev.ts <link|web|pack-smoke> [args...]\n')
      process.exitCode = 1
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
