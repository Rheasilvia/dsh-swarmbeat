import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { Desktop } from '../desktop/app.ts'
import { runtime } from '../desktop/runtime.ts'
import { checkArchiveSource, createProfileHome } from '../environment.ts'
import { listen } from '../web/provider.ts'
import { history, review, selectSwarmBeatPlugin, startReview, view } from '../web/scenario.ts'
import type { AnchorTarget, CheckRecord } from './types.ts'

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

export async function runDesktopUpgradeCheck(options: {
  readonly rc3: AnchorTarget
  readonly rc4: AnchorTarget
  readonly archivePath: string
  readonly screenshotsDir?: string
}): Promise<CheckRecord> {
  const { rc3, rc4, archivePath, screenshotsDir } = options
  const home = createProfileHome('desktop')
  const workspace = join(home, 'Review')
  const dshHome = join(home, '.dsh')
  const profileDir = join(dshHome, 'profiles/desktop')
  const installedPkgPath = join(profileDir, 'node_modules/dsh-swarmbeat/package.json')
  mkdirSync(workspace, { recursive: true })
  if (screenshotsDir !== undefined) mkdirSync(screenshotsDir, { recursive: true })

  const model = await listen()
  const app03 = new Desktop()
  const app04 = new Desktop()
  const steps: string[] = []
  try {
    const host03 = await runtime(rc3.sourceDir, home, model.url)
    let page = await app03.start(host03)
    const userAgent03 = await page.evaluate(() => navigator.userAgent)
    assert.match(userAgent03, /Electron\//)

    const record03 = async (step: string) => {
      assert.deepEqual(app03.errors, [])
      assert.equal(
        await page.getByText(/Swarm view failed to render|Swarm 视图渲染失败/).count(),
        0,
      )
      if (screenshotsDir !== undefined) {
        await page.screenshot({
          path: join(screenshotsDir, `desktop-upgrade-03-${step}.png`),
          animations: 'disabled',
          scale: 'css',
        })
      }
      steps.push(`03:${step}`)
    }

    const { button, enabled } = view(page)
    await button('Plugins').click()
    await button('Choose how to add a plugin').click()
    await page.getByRole('menuitem', { name: /Install a third-party/ }).click()
    await page.getByRole('textbox', { name: 'Package name or address' }).fill(archivePath)
    await button('Install').click()
    const installed = page.getByRole('dialog', { name: 'Installed', exact: true })
    await installed.waitFor({ timeout: 90000 })
    await installed.getByText('Tarball', { exact: true }).waitFor()
    const manifest = z
      .object({ name: z.literal('dsh-swarmbeat'), version: z.string() })
      .parse(JSON.parse(readFileSync(installedPkgPath, 'utf8')))
    const profilePkg = z
      .object({ dependencies: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')))
    checkArchiveSource(profilePkg.dependencies['dsh-swarmbeat'], archivePath)
    await button('Enable now').click()
    await selectSwarmBeatPlugin(page)
    await enabled.waitFor()

    const installedInodeBefore = statSync(installedPkgPath).ino
    const installedMtimeBefore = statSync(installedPkgPath).mtimeMs

    await startReview(page, workspace, model, record03)
    await review(page, model, record03)
    await app03.stop()

    const boardLogPath = findSingleBoardLog(dshHome)
    const boardBytesBeforeUpgrade = readFileSync(boardLogPath).length
    const entriesBefore = readBoardSeqs(boardLogPath)
    assert.equal(
      entriesBefore.at(-1)?.seq,
      8,
      'Expected Finished Board closing seq #8 on 0.3 Desktop',
    )

    rmSync(join(home, 'project'), { recursive: true, force: true })
    rmSync(join(home, 'runtime'), { recursive: true, force: true })

    const host04 = await runtime(rc4.sourceDir, home, model.url)
    page = await app04.start(host04)
    const userAgent04 = await page.evaluate(() => navigator.userAgent)
    assert.match(userAgent04, /Electron\//)

    let historyBytesVerified = false
    const record04 = async (step: string) => {
      assert.deepEqual(app04.errors, [])
      assert.equal(
        await page.getByText(/Swarm view failed to render|Swarm 视图渲染失败/).count(),
        0,
      )
      if (step === 'history') {
        assert.equal(
          readFileSync(boardLogPath).length,
          boardBytesBeforeUpgrade,
          'Viewing Finished Board on 0.4 Desktop after in-place upgrade must not append to board.jsonl',
        )
        historyBytesVerified = true
      }
      if (screenshotsDir !== undefined) {
        await page.screenshot({
          path: join(screenshotsDir, `desktop-upgrade-04-${step}.png`),
          animations: 'disabled',
          scale: 'css',
        })
      }
      steps.push(`04:${step}`)
    }

    await history(page, model, record04)
    await record04('second-round')
    assert(app04.routes.has('GET /api/agy-swarm/snapshot 200'))
    assert(app04.routes.has('GET /api/agy-swarm/events 200'))
    assert(app04.routes.has('GET /api/agy-swarm/turns 200'))
    assert([...app04.routes].every((route) => route.startsWith('GET ')))
    await app04.stop()

    assert.equal(historyBytesVerified, true)
    assert.equal(
      statSync(installedPkgPath).ino,
      installedInodeBefore,
      'In-place Desktop upgrade must retain the exact installed SwarmBeat package without reinstall',
    )
    assert.equal(statSync(installedPkgPath).mtimeMs, installedMtimeBefore)

    const entriesAfter = readBoardSeqs(boardLogPath)
    assert.equal(entriesAfter[8]?.seq, 9)
    assert(entriesAfter[8]?.text.includes('[reopened]'))
    assert.equal(entriesAfter.at(-1)?.seq, 14)

    assert.deepEqual(
      model.blocked.map((item) => item.phase),
      ['live', 'restart'],
    )
    assert(model.blocked.every((item) => item.guidance && !item.unavailable))

    return {
      id: 'upgrade.inplace-03-to-04.desktop',
      status: 'pass',
      detail: `Verified source-built Electron Desktop in-place upgrade ${host03.versions.dsh} (${host03.versions.hostRevision.slice(0, 12)}) -> ${host04.versions.dsh} (${host04.versions.hostRevision.slice(0, 12)}) without reinstall: Finished Board #8 preserved, post-finish isolation held, explicit /swarmit Reopen appended #9 and closed #14`,
      evidence: {
        fromDsh: host03.versions.dsh,
        fromHostRevision: host03.versions.hostRevision,
        toDsh: host04.versions.dsh,
        toHostRevision: host04.versions.hostRevision,
        plugin: manifest,
        noReinstallVerified: true,
        closingSeqBeforeUpgrade: 8,
        reopenedSeqAfterUpgrade: 9,
        finalSeqAfterUpgrade: 14,
        routesOn04: [...app04.routes],
        steps,
        pageErrors03: app03.errors,
        pageErrors04: app04.errors,
      },
    }
  } finally {
    model.close()
    await app03.stop().catch(() => undefined)
    await app04.stop().catch(() => undefined)
    rmSync(home, { recursive: true, force: true, maxRetries: 6 })
  }
}
