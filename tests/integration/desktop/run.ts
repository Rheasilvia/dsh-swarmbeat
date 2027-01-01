import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { arch, platform } from 'node:os'
import { join, resolve } from 'node:path'
import { checkArchiveSource, createProfileHome, detectDshStorageBackend } from '../environment.ts'
import { reportError } from '../reports.ts'
import { z } from 'zod'
import { verifyFeedback } from '../web/feedback.ts'
import { assertPostFinishIsolation, listen } from '../web/provider.ts'
import { verifyRolesAndVerdicts } from '../web/role-verdict.ts'
import { verifyTell } from '../web/tell.ts'
import { verifyMemberControl } from '../web/member-control.ts'
import {
  history,
  review,
  selectSwarmBeatPlugin,
  startReview,
  toggle,
  uninstalled,
  view,
} from '../web/scenario.ts'
import { Desktop } from './app.ts'
import { runtime } from './runtime.ts'
import { groupStreamFrames, summarizeReviewFrames } from './stream-capture.ts'

const [repoArg, archiveArg, out, revision] = process.argv.slice(2)
assert(
  repoArg && archiveArg && archiveArg.endsWith('.tgz') && out && revision,
  'Usage: pnpm run test:desktop DSH_SOURCE CANDIDATE.tgz OUTPUT REVISION',
)
const repo = resolve(repoArg)
const archive = resolve(archiveArg)
const output = resolve(out)
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
mkdirSync(output)
const home = createProfileHome('desktop')
const model = await listen()
const app = new Desktop()
const steps: string[] = []
const report: Record<string, unknown> = {
  os: platform() + '-' + arch(),
  profile: 'desktop',
  install: 'Electron Plugins and Desktop CLI, local .tgz',
  model: 'scripted HTTP loopback',
  revision,
  sha256,
  steps,
}
const name = 'dsh-swarmbeat'
const profile = join(home, '.dsh/profiles/desktop')
const web = join(home, '.dsh/profiles/web/package.json')
const plugin = join(profile, 'node_modules', name, 'package.json')
let interrupted = false
function interrupt() {
  interrupted = true
  void app.stop().catch(() => undefined)
}
process.once('SIGTERM', interrupt)
process.once('SIGINT', interrupt)

async function run() {
  const host = await runtime(repo, home, model.url)
  Object.assign(report, host.versions)
  function cli(...args: string[]) {
    const res = host.cli(...args)
    assert.equal(res.status, 0, res.stderr)
    return res.stdout.trim()
  }
  function check(step: string) {
    assert(!interrupted)
    steps.push(step)
    console.log('OK', step)
  }
  const command = ['plugin', '--profile', 'desktop']
  assert.equal(cli('--version'), host.versions.dsh)
  const first = host.cli(...command, 'list')
  assert.equal(first.status, 1)
  assert.match(first.stderr, /initialize its profile, then fully quit/)
  assert(!existsSync(profile))
  check('uninitialized')
  cli('plugin', '--profile', 'web', 'list')
  const before = readFileSync(web, 'utf8')
  let page = await app.start(host)
  report['agent'] = await page.evaluate(() => navigator.userAgent)
  assert.match(String(report['agent']), /Electron\//)
  assert(existsSync(join(profile, 'package.json')))
  async function record(step: string) {
    assert.deepEqual(app.errors, [])
    if (step === 'board') {
      const { bar, button } = view(page)
      const hint = await bar.getByText('Coordinator waiting', { exact: true }).boundingBox()
      const open = await button('Open Swarm Board').boundingBox()
      assert(hint && open)
      assert(
        hint.x + hint.width <= open.x ||
          hint.y >= open.y + open.height ||
          hint.y + hint.height <= open.y,
        'The board button covers the coordinator waiting status',
      )
    }
    assert.equal(await page.getByText(/Swarm view failed to render|Swarm 视图渲染失败/).count(), 0)
    await page.screenshot({
      path: join(output, step + '.png'),
      animations: 'disabled',
      scale: 'css',
      mask: [page.getByText(archive), page.getByText(/token=|\/home\/|\/Users\/|\/tmp\//)],
    })
    check(step)
  }
  const { button, enabled } = view(page)
  await button('Plugins').click()
  await button('Choose how to add a plugin').click()
  await page.getByRole('menuitem', { name: /Install a third-party/ }).click()
  await page.getByRole('textbox', { name: 'Package name or address' }).fill(archive)
  await button('Install').click()
  const installed = page.getByRole('dialog', { name: 'Installed', exact: true })
  await installed.waitFor({ timeout: 90000 })
  await installed.getByText('Tarball', { exact: true }).waitFor()
  const packageInfo = z.object({ name: z.literal(name), version: z.string() })
  const manifest = packageInfo.parse(JSON.parse(readFileSync(plugin, 'utf8')))
  function verifyInstallation() {
    const dependency = z.object({ version: z.literal(manifest.version) })
    const listing = z.tuple([
      z.object({
        path: z.string(),
        dependencies: z.object({ [name]: dependency }),
      }),
    ])
    for (const flags of [[], ['--lockfile-only']]) {
      const output = cli(...command, 'list', '--json', '--depth=0', ...flags)
      assert(output, 'Desktop CLI returned no package list')
      const [current] = listing.parse(JSON.parse(output))
      assert.equal(
        realpathSync.native(current.path),
        realpathSync.native(profile),
        'Unexpected Desktop profile',
      )
    }
    const saved = z
      .object({ dependencies: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')))
    checkArchiveSource(saved.dependencies[name], archive)
    assert.deepEqual(packageInfo.parse(JSON.parse(readFileSync(plugin, 'utf8'))), manifest)
  }
  report['plugin'] = manifest
  await installed.getByText('Version ' + manifest.version).waitFor()
  await record('installed')
  await button('Enable now').click()
  await selectSwarmBeatPlugin(page)
  await enabled.waitFor()
  const declaration = z
    .object({
      dependencies: z.record(z.string(), z.string()),
      dsh: z.object({ profile: z.object({ bundles: z.array(z.string()) }) }),
    })
    .parse(JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')))
  checkArchiveSource(declaration.dependencies[name], archive)
  assert.equal(declaration.dsh.profile.bundles.filter((value) => value === name).length, 1)
  assert.equal(readFileSync(web, 'utf8'), before)
  const workspace = join(home, 'Review')
  mkdirSync(workspace)
  await startReview(page, workspace, model, record)
  await button('Open Swarm Board').click()
  await view(page).board.waitFor()
  await app.verifyQuietHeartbeat()
  await button('Collapse right sidebar').click()
  await review(page, model, record)
  await toggle(page, record)
  await app.stop()
  verifyInstallation()
  page = await app.start(host)
  await history(page, model, record)
  await record('second-round')
  report['postFinishIsolation'] = model.blocked
  assertPostFinishIsolation(model.blocked)
  report['feedback'] = await verifyFeedback(page, model, workspace, output)
  await verifyRolesAndVerdicts(page, model, workspace, output, report)
  const beforeTell = groupStreamFrames(app.streamFrames)
  report['tell'] = await verifyTell(page, model, record)
  report['memberControl'] = await verifyMemberControl(page, model, record)
  assert(app.routes.has('GET /api/agy-swarm/snapshot 200'))
  assert(app.routes.has('GET /api/agy-swarm/events 200'))
  assert([...app.routes].every((route) => route.startsWith('GET ')))
  assert(app.streamOpens.length > 0, 'Expected captured /api/agy-swarm/events fetch streams')
  assert(
    app.streamOpens.every(
      (open) =>
        open.method === 'GET' &&
        open.hasSwarmIds &&
        open.swarmIds.length >= 1 &&
        open.status === 200 &&
        open.isEventStream,
    ),
    'Expected GET multiplexed ?swarmIds= SSE streams',
  )
  assert(app.cdpEventStreams.length > 0, 'Expected CDP text/event-stream responses')
  assert(
    app.cdpEventStreams.every(
      (stream) =>
        stream.hasSwarmIds && stream.status === 200 && stream.mimeType === 'text/event-stream',
    ),
    'Expected CDP multiplexed text/event-stream responses',
  )
  assert(
    app.streamFrames.some((frame) => frame.event === 'snapshot' && frame.enveloped),
    'Expected swarmId-enveloped snapshot frames',
  )
  assert(
    app.streamFrames.some((frame) => frame.event === 'message' && frame.enveloped),
    'Expected swarmId-enveloped message frames',
  )
  assert(
    app.streamFrames.every(
      (frame) => (frame.event !== 'snapshot' && frame.event !== 'message') || frame.enveloped,
    ),
    'Unexpected un-enveloped multiplexed stream frame',
  )
  assert(app.keepaliveCount >= 1, 'Expected at least one SSE : keepalive heartbeat')
  const groups = groupStreamFrames(app.streamFrames)
  const [reviewFrames] = groups.values()
  assert(reviewFrames && reviewFrames.includes('snapshot #9'))
  const newGroups = [...groups].filter(([id]) => !beforeTell.has(id))
  assert.equal(newGroups.length, 1)
  const tellFrames = newGroups[0]?.[1]
  assert(tellFrames)
  for (const seq of [5, 10, 12, 14])
    assert.equal(reviewFrames.filter((f) => f === 'message #' + seq).length, 1, 'review #' + seq)
  for (const seq of [2, 5])
    assert.equal(tellFrames.filter((f) => f === 'message #' + seq).length, 1, 'tell #' + seq)
  check('read-only-events')
  await app.stop()
  cli(...command, 'remove', name)
  assert(!existsSync(plugin))
  page = await app.start(host)
  await uninstalled(page, model, record)
  await app.stop()
  cli(...command, 'add', archive)
  verifyInstallation()
  page = await app.start(host)
  await view(page).button('Plugins').click()
  await selectSwarmBeatPlugin(page)
  await view(page).enabled.waitFor()
  await view(page).button('New session').filter({ hasText: 'New Session' }).click()
  await view(page).discover()
  await record('cli-installed')
  await app.stop()
  cli(...command, 'remove', name)
  assert.equal(readFileSync(web, 'utf8'), before)
  check('web-unchanged')
}
try {
  await run()
  assert.deepEqual(app.serverErrors, [], 'Unexpected Desktop SwarmBeat server errors')
  report['result'] = 'pass'
} catch (error) {
  const reason = reportError(error, { temp: home, host: repo, archive })
  report['error'] = reason
  report['result'] = interrupted ? 'interrupted' : 'fail'
  console.error(reason)
  process.exitCode = 1
  if (app.page && !app.page.isClosed()) {
    await app.page
      .screenshot({
        path: join(output, 'failure.png'),
        timeout: 4000,
        scale: 'css',
        mask: [
          app.page.locator('input,textarea'),
          app.page.getByText(archive),
          app.page.getByText(/token=|\/home\/|\/Users\/|\/tmp\//),
        ],
      })
      .catch(() => undefined)
  }
} finally {
  report['serverErrors'] = app.serverErrors
  report['routes'] = [...app.routes]
  const timelines = [...groupStreamFrames(app.streamFrames).values()]
  report['frames'] = summarizeReviewFrames(timelines[0] ?? [])
  report['stream'] = {
    timelines,
    opens: app.streamOpens.length,
    keepalives: app.keepaliveCount,
    multiplexed: app.streamOpens.length > 0 && app.streamOpens.every((open) => open.hasSwarmIds),
  }
  model.close()
  try {
    await app.stop()
  } catch {
    report['cleanup'] = 'Electron required forced termination'
    report['result'] = 'fail'
    process.exitCode = 1
  } finally {
    report['storageBackend'] = detectDshStorageBackend(join(home, '.dsh'))
    rmSync(home, { recursive: true, force: true, maxRetries: 6 })
    writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  }
}
