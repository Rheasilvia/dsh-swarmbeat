import assert from 'node:assert/strict'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { arch, platform } from 'node:os'
import { resolve, join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { z } from 'zod'
import {
  checkArchiveSource,
  createProfileHome,
  detectDshStorageBackend,
  isolatedEnvironment,
} from '../environment.ts'
import { reportError } from '../reports.ts'
import { verifyFeedback } from './feedback.ts'
import { listen } from './provider.ts'
import { verifyRolesAndVerdicts } from './role-verdict.ts'
import { history, toggle, uninstalled, review, startReview, view } from './scenario.ts'
import { verifyBlankSettings, verifySettingsRuntime } from './settings.ts'

const [cliArg, tarArg, outArg, revision, hostRevision] = process.argv.slice(2)
assert(
  cliArg && tarArg && tarArg.endsWith('.tgz') && outArg,
  'Usage: pnpm run test:web /path/to/dsh candidate.tgz output-directory [revision] [host-revision]',
)
const cli = resolve(cliArg)
const tarball = resolve(tarArg)
const output = resolve(outArg)
const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')
mkdirSync(output)
const home = createProfileHome('web')
const workspace = join(home, 'Review')
const dshHome = join(home, '.dsh')
const steps: string[] = []
const report: Record<string, unknown> = {
  os: platform() + '-' + arch(),
  node: process.version,
  revision: revision ?? 'unspecified',
  hostRevision: hostRevision ?? process.env['DSH_HOST_REVISION'] ?? 'unspecified',
  storageBackend: 'jsonl',
  sha256,
  profile: 'web',
  install: 'CLI plugin --profile web add local .tgz',
  model: 'scripted loopback HTTP',
  steps,
}
function saveReport(result: string) {
  writeFileSync(join(output, 'report.json'), JSON.stringify({ ...report, result }, null, 2) + '\n')
}
let browser: Browser | undefined
let page: Page | undefined
let host: ChildProcess | undefined
let model: Awaited<ReturnType<typeof listen>> | undefined
let interrupted = false
function interrupt() {
  interrupted = true
  host?.kill('SIGTERM')
  void browser?.close()
}
process.once('SIGINT', interrupt)
process.once('SIGTERM', interrupt)

async function stopHost() {
  if (!host || host.exitCode !== null || host.signalCode !== null) return
  const child = host
  const closed = once(child, 'close')
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
  child.kill('SIGTERM')
  try {
    await closed
  } finally {
    clearTimeout(timer)
  }
}

async function run() {
  const provider = await listen()
  model = provider
  const env = {
    ...isolatedEnvironment(home, provider.url),
    pnpm_config_package_import_method: 'copy',
  }
  const executable = cli.endsWith('.js') ? process.execPath : cli
  const prefix = cli.endsWith('.js') ? [cli] : []
  const options = { env, cwd: workspace }

  const invoke = (...args: string[]) =>
    execFileSync(executable, [...prefix, ...args], {
      ...options,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      timeout: 90000,
    }).trim()
  const plugin = (action: string, target: string) =>
    invoke('plugin', '--profile', 'web', action, target)

  async function start(page: Page): Promise<string> {
    assert(!interrupted, 'Run interrupted')
    const child = spawn(
      executable,
      [...prefix, 'web', '--host', '127.0.0.1', '--no-open', '--port', '0'],
      options,
    )
    host = child
    const url = await new Promise<string>((accept, reject) => {
      let buffer = ''
      const timer = setTimeout(() => reject(new Error('DSH Web did not start')), 45000)
      const consume = (chunk: Buffer) => {
        buffer = (buffer + chunk.toString()).slice(-8192)
        const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[a-zA-Z0-9_-]+)\s/.exec(buffer)
        if (match?.[1]) {
          clearTimeout(timer)
          accept(match[1])
        }
      }
      child.stdout.on('data', consume)
      child.stderr.on('data', consume)
      child.once('exit', () => {
        clearTimeout(timer)
        reject(new Error('DSH Web exited before startup'))
      })
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
    })
    await page.goto(url)
    const { button } = view(page)
    await button('Plugins').waitFor()
    return url
  }

  browser = await chromium.launch({
    handleSIGINT: false,
    handleSIGTERM: false,
    ...(process.env['CHROME_BIN']
      ? { executablePath: process.env['CHROME_BIN'] }
      : { channel: 'chrome' }),
  })
  report['browser'] = browser.version()
  const tab = await browser.newPage({ locale: 'en-US', viewport: { width: 1570, height: 920 } })
  page = tab
  tab.setDefaultTimeout(12500)
  await tab.addLocatorHandler(view(tab).button('Continue'), async (notice) => {
    await notice.click()
  })

  const errors: string[] = []
  report['pageErrors'] = errors
  tab.on('pageerror', (e) => errors.push(e.name))
  async function record(step: string) {
    assert.deepEqual(errors, [])
    assert.equal(await tab.getByText(/Swarm view failed to render|Swarm 视图渲染失败/).count(), 0)
    await tab.screenshot({ path: join(output, step + '.png'), animations: 'disabled' })
    steps.push(step)
    console.log('OK', step)
  }
  mkdirSync(workspace)
  const version = invoke('--version')
  report['dsh'] = version
  plugin('add', tarball)
  const profile = createRequire(join(dshHome, 'profiles/web/package.json'))
  const manifest = z
    .object({ name: z.literal('dsh-swarmbeat'), version: z.string() })
    .parse(profile('dsh-swarmbeat/package.json'))
  const source = z
    .object({ dependencies: z.object({ 'dsh-swarmbeat': z.string() }) })
    .parse(profile('./package.json'))
  checkArchiveSource(source.dependencies['dsh-swarmbeat'], tarball)
  report['plugin'] = manifest
  console.log({ version, manifest, sha256 })
  const settingsEvidence: Record<string, unknown> = {}
  report['settings'] = settingsEvidence
  await start(tab)
  await startReview(tab, workspace, provider, record, () =>
    verifyBlankSettings(tab, dshHome, output, settingsEvidence),
  )
  await review(tab, provider, record)
  await toggle(tab, record)
  await tab.goto('about:blank')
  await stopHost()
  const restartedUrl = await start(tab)
  await history(tab, provider, record)
  await record('second-round')
  report['feedback'] = await verifyFeedback(tab, provider, workspace, output)
  await verifyRolesAndVerdicts(tab, provider, workspace, output, report)
  await verifySettingsRuntime(
    tab,
    browser,
    restartedUrl,
    provider,
    workspace,
    dshHome,
    output,
    settingsEvidence,
  )
  report['storageBackend'] = detectDshStorageBackend(dshHome)
  await tab.goto('about:blank')
  await stopHost()
  plugin('remove', 'dsh-swarmbeat')
  await start(tab)
  provider.idle()
  await uninstalled(tab, provider, record)
  report['postFinishIsolation'] = provider.blocked
  assert.deepEqual(
    provider.blocked.map((item) => item.phase),
    ['live', 'restart'],
  )
  assert(
    provider.blocked.every((item) => item.guidance),
    'Missing /swarmit guidance in blocked send_message result',
  )
  assert(
    provider.blocked.every((item) => !item.unavailable),
    'Blocked send_message result lost guidance behind generic unavailable error',
  )
  assert(!interrupted, 'Run interrupted')
}
try {
  await run()
  saveReport('pass')
} catch (error) {
  const reason = reportError(error, { temp: home, archive: tarball, dsh: cli })
  report['error'] = reason
  saveReport(interrupted ? 'interrupted' : 'fail')
  if (page && !page.isClosed()) {
    await page
      .screenshot({
        path: join(output, 'failure.png'),
        timeout: 4000,
        mask: [page.locator('input,textarea'), page.getByText(/token=|\/home\/|\/Users\/|\/tmp\//)],
      })
      .catch(() => undefined)
  }
  console.error(reason)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => undefined)
  await stopHost()
  model?.close()
  rmSync(home, { recursive: true, force: true, maxRetries: 6 })
}
