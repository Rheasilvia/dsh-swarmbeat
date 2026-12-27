import assert from 'node:assert/strict'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { z } from 'zod'
import { checkArchiveSource, createProfileHome, isolatedEnvironment } from '../environment.ts'
import { listen } from '../web/provider.ts'
import { history, review, startReview, view } from '../web/scenario.ts'
import type { AnchorTarget, CheckRecord } from './types.ts'

async function stopChild(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const closed = once(child, 'close')
  const timer = setTimeout(() => child.kill('SIGKILL'), 8000)
  child.kill('SIGTERM')
  try {
    await closed
  } finally {
    clearTimeout(timer)
  }
}

function findSingleBoardLog(dshHome: string): string {
  const swarmRoot = join(dshHome, 'agy-swarm')
  const entries = readdirSync(swarmRoot, { withFileTypes: true }).filter(
    (entry) => entry.isDirectory() && entry.name !== '.tmp',
  )
  const boardPaths = entries
    .map((entry) => join(swarmRoot, entry.name, 'board.jsonl'))
    .filter((candidate) => {
      try {
        return statSync(candidate).isFile()
      } catch {
        return false
      }
    })
  assert.equal(
    boardPaths.length,
    1,
    `Expected exactly 1 board.jsonl under ${swarmRoot}, found ${String(boardPaths.length)}`,
  )
  return boardPaths[0]!
}

function readBoardSeqs(
  boardLogPath: string,
): readonly { readonly seq: number; readonly text: string }[] {
  return readFileSync(boardLogPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as { readonly seq: number; readonly text: string })
}

export async function runWebUpgradeCheck(options: {
  readonly rc3: AnchorTarget
  readonly rc4: AnchorTarget
  readonly archivePath: string
  readonly screenshotsDir?: string
}): Promise<CheckRecord> {
  const { rc3, rc4, archivePath, screenshotsDir } = options
  const home = createProfileHome('web')
  const workspace = join(home, 'Review')
  const dshHome = join(home, '.dsh')
  mkdirSync(workspace, { recursive: true })
  if (screenshotsDir !== undefined) mkdirSync(screenshotsDir, { recursive: true })

  const provider = await listen()
  let browser: Browser | undefined
  let activeHost: ChildProcess | undefined
  try {
    const env = {
      ...isolatedEnvironment(home, provider.url),
      pnpm_config_package_import_method: 'copy',
    }
    const invoke = (cliBin: string, ...args: string[]) => {
      const executable = cliBin.endsWith('.js') ? process.execPath : cliBin
      const prefix = cliBin.endsWith('.js') ? [cliBin] : []
      return execFileSync(executable, [...prefix, ...args], {
        env,
        cwd: workspace,
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 90000,
      }).trim()
    }

    const startWeb = async (cliBin: string, page: Page): Promise<string> => {
      const executable = cliBin.endsWith('.js') ? process.execPath : cliBin
      const prefix = cliBin.endsWith('.js') ? [cliBin] : []
      const child = spawn(
        executable,
        [...prefix, 'web', '--host', '127.0.0.1', '--no-open', '--port', '0'],
        { env, cwd: workspace },
      )
      activeHost = child
      const url = await new Promise<string>((accept, reject) => {
        let buffer = ''
        const timer = setTimeout(
          () => reject(new Error(`DSH Web (${cliBin}) did not start`)),
          45000,
        )
        const consume = (chunk: Buffer) => {
          buffer = (buffer + chunk.toString()).slice(-8192)
          const match = /dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[a-zA-Z0-9_-]+)\s/.exec(
            buffer,
          )
          if (match?.[1]) {
            clearTimeout(timer)
            accept(match[1])
          }
        }
        child.stdout.on('data', consume)
        child.stderr.on('data', consume)
        child.once('exit', () => {
          clearTimeout(timer)
          reject(new Error(`DSH Web (${cliBin}) exited before startup`))
        })
        child.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
      })
      await page.goto(url)
      await view(page).button('Plugins').waitFor()
      return url
    }

    const dsh03Version = invoke(rc3.cliBin, '--version')
    const dsh04Version = invoke(rc4.cliBin, '--version')
    invoke(rc3.cliBin, 'plugin', '--profile', 'web', 'add', archivePath)

    const profileReq = createRequire(join(dshHome, 'profiles/web/package.json'))
    const manifest = z
      .object({ name: z.literal('dsh-swarmbeat'), version: z.string() })
      .parse(profileReq('dsh-swarmbeat/package.json'))
    const profilePkg = z
      .object({ dependencies: z.object({ 'dsh-swarmbeat': z.string() }) })
      .parse(profileReq('./package.json'))
    checkArchiveSource(profilePkg.dependencies['dsh-swarmbeat'], archivePath)

    const installedPkgPath = join(dshHome, 'profiles/web/node_modules/dsh-swarmbeat/package.json')
    const installedInodeBefore = statSync(installedPkgPath).ino
    const installedMtimeBefore = statSync(installedPkgPath).mtimeMs

    browser = await chromium.launch({
      handleSIGINT: false,
      handleSIGTERM: false,
      ...(process.env['CHROME_BIN']
        ? { executablePath: process.env['CHROME_BIN'] }
        : { channel: 'chrome' }),
    })
    const tab = await browser.newPage({ locale: 'en-US', viewport: { width: 1570, height: 920 } })
    tab.setDefaultTimeout(15000)
    await tab.addLocatorHandler(view(tab).button('Continue'), async (notice) => {
      await notice.click()
    })

    const errors: string[] = []
    tab.on('pageerror', (e) => errors.push(e.name))
    const steps: string[] = []
    let boardLogPath = ''
    let boardBytesBeforeUpgrade = 0
    let historyBytesVerified = false

    const record = async (step: string) => {
      assert.deepEqual(errors, [])
      assert.equal(await tab.getByText(/Swarm view failed to render|Swarm 视图渲染失败/).count(), 0)
      if (step === 'history' && boardLogPath.length > 0) {
        assert.equal(
          readFileSync(boardLogPath).length,
          boardBytesBeforeUpgrade,
          'Viewing Finished Board on 0.4 Web after in-place upgrade must not append to board.jsonl',
        )
        historyBytesVerified = true
      }
      if (screenshotsDir !== undefined) {
        await tab.screenshot({
          path: join(screenshotsDir, `web-upgrade-${step}.png`),
          animations: 'disabled',
        })
      }
      steps.push(step)
    }

    await startWeb(rc3.cliBin, tab)
    await startReview(tab, workspace, provider, record)
    await review(tab, provider, record)
    await tab.goto('about:blank')
    await stopChild(activeHost)
    activeHost = undefined

    boardLogPath = findSingleBoardLog(dshHome)
    boardBytesBeforeUpgrade = readFileSync(boardLogPath).length
    const entriesBefore = readBoardSeqs(boardLogPath)
    assert.equal(entriesBefore.at(-1)?.seq, 8, 'Expected Finished Board closing seq #8 on 0.3 Web')

    await startWeb(rc4.cliBin, tab)
    await history(tab, provider, record)
    await record('second-round-on-04')
    await tab.goto('about:blank')
    await stopChild(activeHost)
    activeHost = undefined

    assert.equal(historyBytesVerified, true, 'Expected history step verification on 0.4 Web')
    assert.equal(
      statSync(installedPkgPath).ino,
      installedInodeBefore,
      'In-place Web upgrade must retain the exact installed SwarmBeat package without reinstall',
    )
    assert.equal(statSync(installedPkgPath).mtimeMs, installedMtimeBefore)

    const entriesAfter = readBoardSeqs(boardLogPath)
    assert.equal(entriesAfter[8]?.seq, 9)
    assert(entriesAfter[8]?.text.includes('[reopened]'))
    assert.equal(entriesAfter.at(-1)?.seq, 14)

    assert.deepEqual(
      provider.blocked.map((item) => item.phase),
      ['live', 'restart'],
    )
    assert(provider.blocked.every((item) => item.guidance && !item.unavailable))

    return {
      id: 'upgrade.inplace-03-to-04.web',
      status: 'pass',
      detail: `Verified real DSH Web in-place upgrade ${dsh03Version} -> ${dsh04Version} without reinstall: Finished Board #8 preserved on historical open, post-finish isolation held, explicit /swarmit Reopen appended #9 and closed #14`,
      evidence: {
        fromDsh: dsh03Version,
        toDsh: dsh04Version,
        plugin: manifest,
        browser: browser.version(),
        noReinstallVerified: true,
        closingSeqBeforeUpgrade: 8,
        reopenedSeqAfterUpgrade: 9,
        finalSeqAfterUpgrade: 14,
        steps,
        pageErrors: errors,
      },
    }
  } finally {
    await browser?.close().catch(() => undefined)
    await stopChild(activeHost)
    provider.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 6 })
  }
}
