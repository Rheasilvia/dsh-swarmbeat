import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'

function version(dir: string) {
  return z
    .object({ version: z.string() })
    .parse(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).version
}

function sandboxedElectron(app: string, home: string) {
  const dist = join(app, 'node_modules/electron/dist')
  const shell = join(home, 'shell')
  const helper = process.env['CHROME_DEVEL_SANDBOX'] ?? '/opt/google/chrome/chrome-sandbox'
  const stat = statSync(helper)
  assert.equal(stat.uid, 0)
  assert.equal(stat.mode & 0o4777, 0o4755)
  mkdirSync(shell)
  for (const name of readdirSync(dist)) {
    const source = join(dist, name)
    const target = join(shell, name)
    if (name === 'electron') copyFileSync(source, target)
    else symlinkSync(name === 'chrome-sandbox' ? helper : source, target)
  }
  return join(shell, 'electron')
}

export async function runtime(repo: string, home: string, url: string) {
  assert.equal(process.platform, 'linux')
  assert.equal(process.arch, 'x64')
  assert(process.env['DISPLAY'], 'Requires a Linux X display')
  const app = join(repo, 'apps/desktop')
  const cliDir = join(repo, 'apps/cli')
  const hostDir = join(repo, 'apps/desktop-host')
  const projectDir = join(home, 'project')
  const support = join(home, 'runtime')
  const primary = join(support, 'primary-runtime')
  const pnpm = join(app, 'node_modules/pnpm')
  const electron = sandboxedElectron(app, home)
  const env = {
    PATH: process.env['PATH'],
    DISPLAY: process.env['DISPLAY'],
    XAUTHORITY: process.env['XAUTHORITY'],
    LANG: 'en_US.UTF-8',
    SSH_CONNECTION: '127.0.0.1 55555 127.0.0.1 22',
    HOME: home,
    DSH_HOME: join(home, '.dsh'),
    DSH_AGENTS_HOME: join(home, '.agents'),
    DSH_TELEMETRY_DISABLED: '1',
    DSH_DESKTOP_USER_DATA_DIR: join(home, 'user-data'),
    DSH_DESKTOP_OPEN_DEVTOOLS: '0',
    DSH_DESKTOP_PRIMARY_RUNTIME_DIR: primary,
    DSH_DESKTOP_DSH_DIR: projectDir,
    DEEPSEEK_API_KEY: 'local-model-only',
    DEEPSEEK_BASE_URL: url,
  }
  const nodeEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' }
  const nodeVersion = execFileSync(electron, ['-p', 'process.versions.node'], {
    env: nodeEnv,
    encoding: 'utf8',
  }).trim()
  const desktop = version(app)
  const pnpmVersion = version(pnpm)
  const dsh = version(cliDir)
  const { DESKTOP_HOST_PROTOCOL_VERSION } = z
    .object({ DESKTOP_HOST_PROTOCOL_VERSION: z.number() })
    .parse(await import(join(app, 'src/host-protocol.ts')))
  const { prepareDevelopmentProject } = z
    .object({
      prepareDevelopmentProject: z.custom<(options: unknown) => string>(
        (v) => typeof v === 'function',
      ),
    })
    .parse(await import(join(app, 'scripts/development-project.ts')))
  const linuxTarget = readFileSync(join(app, 'scripts/desktop-build-paths.mjs'), 'utf8').includes(
    "'linux-x64'",
  )
  prepareDevelopmentProject({
    projectDir,
    cliDir,
    hostDir,
    dependencyDir: join(repo, 'node_modules/.pnpm/node_modules'),
    release: {
      schemaVersion: 1,
      version: desktop,
      nodeVersion,
      pnpmVersion,
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION,
    },
    target: linuxTarget ? 'linux-x64' : 'mac-x64',
  })
  if (!linuxTarget) {
    const file = join(projectDir, 'desktop-runtime.json')
    const metadata = z
      .looseObject({ platform: z.literal('darwin'), arch: z.literal('x64') })
      .parse(JSON.parse(readFileSync(file, 'utf8')))
    writeFileSync(file, JSON.stringify({ ...metadata, platform: process.platform }))
  }
  mkdirSync(join(primary, 'dependencies'), { recursive: true })
  symlinkSync(pnpm, join(primary, 'dependencies/pnpm'))
  symlinkSync(join(app, 'scripts/node-bin'), join(support, 'bin'))
  const entry = pathToFileURL(join(hostDir, 'lib/cli.js')).href
  const launch =
    'import {runDesktopCli} from ' +
    JSON.stringify(entry) +
    '; await runDesktopCli(' +
    JSON.stringify(support) +
    ')'
  function cli(...args: string[]) {
    return spawnSync(electron, ['--input-type=module', '-e', launch, 'dsh', ...args], {
      cwd: home,
      env: nodeEnv,
      encoding: 'utf8',
      timeout: 90000,
    })
  }
  return {
    electron,
    app,
    env,
    cli,
    versions: { desktop, dsh, nodeVersion, pnpmVersion, linuxTarget },
  }
}
