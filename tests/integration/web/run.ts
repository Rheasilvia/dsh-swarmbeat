import assert from 'node:assert/strict'
import { spawn, execFileSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { z } from 'zod'
import { listen } from './provider.ts'
import { startReview, view } from './scenario.ts'

const [cliArg, tarArg, outArg] = process.argv.slice(2)
assert(
  cliArg && tarArg && tarArg.endsWith('.tgz') && outArg,
  'Usage: pnpm run test:web /path/to/dsh candidate.tgz output-directory',
)
const cli = resolve(cliArg)
const tarball = resolve(tarArg)
const output = resolve(outArg)
const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex')
mkdirSync(output)
const home = mkdtempSync(join(tmpdir(), 'swarmbeat-web-'))
const workspace = join(home, 'Review')
const dshHome = join(home, '.dsh')
const provider = await listen()
const env = {
  PATH: process.env['PATH'],
  HOME: home,
  DSH_HOME: dshHome,
  DSH_AGENTS_HOME: join(home, '.agents'),
  DEEPSEEK_API_KEY: 'local-model-only',
  DEEPSEEK_BASE_URL: provider.url,
}
const options = { env, cwd: workspace }
let host: ChildProcess | undefined
const invoke = (...args: string[]) =>
  execFileSync(cli, args, {
    ...options,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    timeout: 90000,
  }).trim()
const plugin = (action: string, target: string) =>
  invoke('plugin', '--profile', 'web', action, target)

async function stop() {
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

async function start(page: Page) {
  const child = spawn(cli, ['web', '--no-open', '--port', '0'], options)
  host = child
  const url = await new Promise<string>((accept, reject) => {
    let buffer = ''
    const timer = setTimeout(() => reject(new Error('DSH Web did not start')), 45000)
    const consume = (chunk: Buffer) => {
      buffer += chunk.toString()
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
    child.once('error', reject)
  })
  await page.goto(url)
  const { button } = view(page)
  await button('Plugins').waitFor()
  if (await button('Continue').isVisible()) await button('Continue').click()
}

const browser = await chromium.launch({
  executablePath: process.env['CHROME_BIN'] ?? '/usr/bin/google-chrome',
})
const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1570, height: 920 } })
page.setDefaultTimeout(12500)
const steps: string[] = []
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.name))
async function record(step: string) {
  assert.deepEqual(errors, [])
  assert.equal(await page.getByTestId('swarm-slot-error-fallback').count(), 0)
  await page.screenshot({ path: join(output, step + '.png'), animations: 'disabled' })
  steps.push(step)
  console.log('OK', step)
}
try {
  mkdirSync(workspace)
  const version = invoke('--version')
  plugin('add', tarball)
  const profile = createRequire(join(dshHome, 'profiles/web/package.json'))
  const manifest = z
    .object({ name: z.literal('dsh-swarmbeat'), version: z.string() })
    .parse(profile('dsh-swarmbeat/package.json'))
  console.log({ version, manifest, sha256 })
  await start(page)
  await startReview(page, workspace, provider, record)
  writeFileSync(
    join(output, 'report.json'),
    JSON.stringify({ version, manifest, sha256, steps }, null, 2),
  )
} catch (error) {
  console.error((await page.locator('body').ariaSnapshot()).slice(-1800))
  throw error
} finally {
  await browser.close()
  await stop()
  provider.close()
  rmSync(home, { recursive: true, force: true })
}
