import assert from 'node:assert/strict'
import { basename } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import type { Provider } from './provider.ts'

export const goal =
  '/swarmit 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。'
export const sessionTitle = 'README review'
export const prompts = {
  commands: 'Check the activation command in README.',
  defaults: 'Check the default workspace mode.',
  verifier: 'Review both findings independently.',
  'api-reviewer': 'Verify the independent role probe read-only.',
}
let commandsTurn1Tools: readonly string[] | undefined
export type Evidence = (step: string) => Promise<void>

async function textMetrics(run: Locator) {
  return run.evaluate(async (node) => {
    await document.fonts.ready
    const cap = document.createElement('span')
    cap.style.cssText = 'display:inline-block;width:0;height:1cap;vertical-align:baseline'
    node.prepend(cap)
    const { top, bottom } = cap.getBoundingClientRect()
    cap.remove()
    return { baseline: bottom, center: (top + bottom) / 2 }
  })
}

async function checkCommandPill(page: Page) {
  const pill = page.getByRole('button', { name: '/swarmit', exact: true })
  const command = await textMetrics(pill.getByText('/swarmit', { exact: true }))
  const body = await textMetrics(page.getByText(goal.slice('/swarmit '.length), { exact: true }))
  const bee = await pill.locator('svg').boundingBox()
  assert(bee && Math.abs(bee.y + bee.height / 2 - command.center) < 1, 'Misaligned /swarmit icon')
  assert(Math.abs(command.baseline - body.baseline) < 1, 'Misaligned /swarmit baseline')
}

export async function handlePreviewNotice(page: Page) {
  const notice = page.getByRole('dialog', { name: 'Preview Notice', exact: true })
  const proceed = notice.getByRole('button', { name: 'Continue', exact: true })
  await page.addLocatorHandler(proceed, async (button) => {
    await button.click()
  })
}

export function view(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const input = page.locator('[data-composer-input][contenteditable="true"]').first()
  const text = (name: string) => page.getByText(name, { exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const send = async (message: string) => {
    await input.fill(message)
    await input.press('Enter')
  }
  const clearSlash = async () => {
    await input.press('Escape')
    await input.press('ControlOrMeta+a')
    await input.press('Backspace')
  }
  const openSlash = async (query: '/' | '/swarmit' = '/') => {
    await input.click()
    await input.fill(query)
    await input.press('End')
  }
  const discover = async (query: '/' | '/swarmit' = '/swarmit', command: 'swarmit' = 'swarmit') => {
    await openSlash(query)
    const option = page.getByRole('option', { name: new RegExp('^' + command + ' ') })
    await option.waitFor()
    const icon = option.locator('svg[aria-hidden="true"]')
    await icon.first().waitFor()
    assert.equal(await icon.count(), 1)
    const placed = await option.evaluate((node, expectedLabel) => {
      const svg = node.querySelector('svg[aria-hidden="true"]')?.getBoundingClientRect()
      const label = [...node.children]
        .find((child) => child.textContent === expectedLabel && !child.hasAttribute('aria-hidden'))
        ?.getBoundingClientRect()
      return (
        svg !== undefined &&
        label !== undefined &&
        svg.width > 0 &&
        svg.height > 0 &&
        svg.right <= label.left
      )
    }, command)
    assert(placed, 'Expected an icon before /' + command)
    return option
  }
  const activate = async (message: string) => {
    const spaceIndex = message.indexOf(' ')
    const rawCommand = spaceIndex >= 0 ? message.slice(1, spaceIndex) : message.slice(1)
    assert(message.startsWith('/') && rawCommand === 'swarmit', 'Unsupported command: ' + message)
    const body = spaceIndex >= 0 ? message.slice(spaceIndex + 1) : ''
    await (await discover('/', rawCommand)).click()
    await input.press('End')
    if (body.length > 0) await page.keyboard.insertText(' ' + body)
    await input.press('Enter')
  }
  const idleComposer = page.getByRole('button', {
    name: 'Send message',
    exact: true,
    disabled: true,
  })
  const enabled = page.getByRole('switch', { name: 'Enable SwarmBeat', checked: true })
  const bar = page.getByRole('region', { name: 'Swarm (Running)' })
  const board = page.getByRole('region', { name: 'Swarm Board', exact: true })
  return {
    button,
    input,
    idleComposer,
    text,
    tab,
    send,
    clearSlash,
    openSlash,
    discover,
    activate,
    enabled,
    bar,
    board,
  }
}

export async function selectSwarmBeatPlugin(page: Page) {
  const toggleSwitch = page.getByRole('switch', { name: 'Enable SwarmBeat' })
  const navItem = page
    .getByRole('navigation', { name: 'Plugin navigation' })
    .getByRole('button', { name: 'SwarmBeat', exact: true })
  await toggleSwitch.or(navItem).first().waitFor()
  if (!(await toggleSwitch.isVisible()) && (await navItem.isVisible())) {
    await navItem.click()
  }
  await toggleSwitch.waitFor()
}

export async function startReview(
  page: Page,
  workspace: string,
  model: Provider,
  record: Evidence,
  onBlankSessionReady?: () => Promise<void>,
) {
  commandsTurn1Tools = undefined
  const { button, enabled, send, activate, text, bar } = view(page)
  await button('Plugins').click()
  await selectSwarmBeatPlugin(page)
  await enabled.waitFor()
  await record('enabled')
  await button('New session').filter({ hasText: 'New Session' }).click()
  await button('Add workspace').click()
  const picker = page.getByRole('dialog', {
    name: /^(Select Workspace Directory|Select folder)$/,
  })
  const folder = basename(workspace)
  const row = picker.getByRole('listitem').getByRole('button', { name: folder, exact: true })
  await row.click()
  await row.and(picker.locator('[aria-current="true"]')).waitFor()
  await picker.getByRole('button', { name: 'Open', exact: true }).click()
  await button('Choose workspace').getByText(folder, { exact: true }).waitFor()
  if (onBlankSessionReady) await onBlankSessionReady()
  await send('Ready for a read-only review?')
  const first = await model.next('coordinator')
  assert(first.tools.includes('subagent'))
  assert(!first.tools.includes('swarm'))
  first.say('Ready.')
  await text('Ready.').waitFor()
  await activate(goal)
  const failed = page.getByRole('button', {
    name: /Swarm Launch.*Swarm launch failed|Swarm 协作启动.*Swarm 启动失败/,
  })
  await button('/swarmit').or(failed).waitFor()
  if (await failed.isVisible()) {
    await failed.click()
    throw new Error(await failed.locator('xpath=..').locator('pre').innerText())
  }
  const root = await model.next('coordinator')
  assert.equal(root.text.filter((t) => t === goal).length, 1)
  assert(!root.tools.includes('post_message'))
  assert(!root.tools.includes('subagent'))
  assert(!root.tools.includes('send_message'))
  assert.equal(await bar.count(), 0)
  await checkCommandPill(page)
  await record('goal')
  root.call('swarm', { action: 'add', name: 'commands', brief: prompts.commands })
  const worker = await model.next('commands')
  assert(worker.tools.includes('read'), 'Worker missing preset read tool on Turn 1')
  assert(!worker.tools.includes('subagent'))
  assert(!worker.tools.includes('send_message'))
  commandsTurn1Tools = [...worker.tools].sort()
  worker.call('read_board', { since: 0 })
  const read = await model.next('commands')
  assert.match(read.result, /"head":1/)
  read.call('swarm_wait', { since: 1, mentions_only: true })
  await bar.waitFor()
  assert.equal(await bar.evaluate((node) => getComputedStyle(node).boxSizing), 'border-box')
  await button('@commands waiting').waitFor()
  await record('parked')
}

const progress = 'The default workspace mode is inherit.'
const request = 'Confirm the activation command.'
const verified = '@coordinator [done] Both checks agree with README.'
const summary =
  'Both checks passed. Use /swarmit in a root session. The default workspace mode is inherit.'

interface ExpectedSwarmPanelRow {
  readonly status: 'running' | 'waiting' | 'done'
  readonly text: string
  readonly time: string
}

async function checkPanel(
  page: Page,
  expected: ExpectedSwarmPanelRow,
  record: Evidence,
  step: string,
) {
  const toggle = page.getByRole('button', { name: /^Session panel( |$)/ })
  await toggle.click()
  const section = page.locator('[data-session-panel-activities="agy-swarm"]')
  const row = section.locator(
    `[data-activity-row="swarm"][data-activity-status="${expected.status}"]`,
  )
  await row.locator('[data-activity-text]').getByText(expected.text, { exact: true }).waitFor()
  await row.locator('[data-activity-time]').getByText(expected.time, { exact: true }).waitFor()
  assert.equal(await section.locator('[data-activity-row]').count(), 1)
  await record(step)
  await toggle.click()
  await section.waitFor({ state: 'hidden' })
}

async function expectActivity(page: Page) {
  await page.getByRole('button', { name: /Session panel .*Swarm(?:$|,)/ }).waitFor()
}

async function checkHistoricalWorker(model: Provider, phase: 'live' | 'restart') {
  const normal = await model.next('coordinator')
  const swarmTools = [
    'swarm',
    'swarm_thread',
    'swarm_task',
    'post_message',
    'read_board',
    'swarm_wait',
    'stage_artifact',
  ]
  const leaked = normal.tools.filter((name) => swarmTools.includes(name))
  console.log('post-finish tools', phase, 'swarmTools', leaked.length, 'retirement', normal.retired)
  assert.deepEqual(leaked, [])
  assert(normal.tools.includes('subagent'))
  normal.call('list_agents', {})
  const listed = await model.next('coordinator')
  assert(listed.result.includes('verifier'))
  listed.call('send_message', { agent: 'verifier', message: 'Check the closed board.' })
  const response = await model.next('coordinator', true)
  const observation = {
    phase,
    guidance: response.result.includes('/swarmit'),
    unavailable: response.result.includes('is unavailable'),
    retired: normal.retired,
  }
  model.blocked.push(observation)
  console.log('post-finish blocked', observation)
  return response
}

export function assertCommandWake(wake: { text: readonly string[]; fresh: readonly string[] }) {
  const notice = wake.fresh.filter((line) => line.startsWith('[board]'))
  assert.equal(notice.length, 1, 'Expected one fresh board notice for @commands')
  const triggers = wake.text.filter(
    (line) => line.startsWith('[board]') && line.split('\n').includes('trigger: #5'),
  )
  assert.deepEqual(triggers, notice, 'Expected exactly one current trigger for board post #5')
  assert(notice[0]?.includes(progress) && notice[0].includes(request))
}

export async function review(page: Page, model: Provider, record: Evidence) {
  const { button, text, bar, board, tab, send, clearSlash, openSlash, discover, input } = view(page)
  for (const name of ['defaults', 'verifier'] as const) {
    const next = await model.next('coordinator')
    assert.match(next.result, /"kind":"inherit"/)
    next.call('swarm', { action: 'add', name, brief: prompts[name] })
  }
  const coordinator = await model.next('coordinator')
  assert.match(coordinator.result, /"brief_seq":3/)
  coordinator.say('Two workers are checking README. A verifier will review their findings.')
  const defaults = await model.next('defaults')
  const verifier = await model.next('verifier')
  await bar.getByText(/Coordinator waiting/).waitFor()
  const waitingRow = page.getByRole('status').filter({ hasText: /Workers running:|工作者执行中：/ })
  await waitingRow.waitFor()
  const waitingElapsed = waitingRow.getByText(/^(?:\d+h )?(?:\d+m )?\d+s$/)
  await waitingElapsed.waitFor()
  assert.equal(await waitingElapsed.getAttribute('aria-hidden'), 'true')
  assert.match((await waitingElapsed.innerText()).trim(), /^(?:\d+h )?(?:\d+m )?\d+s$/)
  defaults.call('post_message', {
    to: [],
    text: '[checkpoint] For @commands reference. ' + progress,
  })
  const update = await model.next('defaults')
  assert.match(update.result, /"seq":4/)
  await bar.getByText(/Latest #4/).waitFor()
  assert(await button('@commands waiting').isVisible())
  model.idle()
  await button('Open Swarm Board').click()
  await tab('Overview').and(page.locator('[aria-selected="true"]')).waitFor()
  await tab('Board').click()
  const post = (seq: number) => board.locator('article[data-seq="' + seq + '"]')
  await post(4).getByText(progress).waitFor()
  await expectActivity(page)
  await checkPanel(
    page,
    { status: 'running', text: '2 working · 1 waiting', time: '#4' },
    record,
    'panel-waiting',
  )
  await record('waiting')
  update.call('post_message', { to: ['@commands'], text: request })
  const wake = await model.next('commands')
  assert(wake.tools.includes('read'), 'Cold-resumed worker lost preset read tool')
  assert(!wake.tools.includes('subagent'))
  assert(!wake.tools.includes('send_message'))
  assert(commandsTurn1Tools !== undefined, 'Missing Turn 1 tool snapshot for commands worker')
  assert.deepEqual(
    [...wake.tools].sort(),
    commandsTurn1Tools,
    'Cold-resumed worker tool catalog drifted from Turn 1',
  )
  assertCommandWake(wake)
  const sent = await model.next('defaults')
  model.idle()
  await post(5).getByText(request).waitFor()
  await button('@commands working').waitFor()
  await expectActivity(page)
  await checkPanel(
    page,
    { status: 'running', text: '3 working', time: '#5' },
    record,
    'panel-running',
  )
  assert.equal(await board.getByRole('textbox').count(), 0)
  assert.deepEqual(
    await board
      .getByRole('article')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-seq'))),
    ['1', '2', '3', '4', '5'],
  )
  assert(await waitingElapsed.isVisible())
  await record('board')
  await tab('Graph').click()
  const graphCanvas = board.getByRole('img', {
    name: /^(Swarm mention topology graph|Swarm 协同提及拓扑图)$/,
  })
  await graphCanvas.waitFor()
  await button('Jump to #5').waitFor()
  const signals = graphCanvas.locator('[data-signal="edge"]')
  assert.equal(await signals.count(), 1)
  const delivery = graphCanvas.locator(
    '[role="graphics-symbol"][aria-label*="@defaults -> @commands ("]',
  )
  const head = delivery.locator('[data-signal="head"]')
  assert(
    await head.evaluate((node) => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return node.getAnimations().length === 0
      }
      const style = getComputedStyle(node)
      return style.offsetPath !== 'none' && style.animationName !== 'none'
    }),
    'Expected the #5 signal to follow the defaults to commands route',
  )
  await record('graph')
  await button('Previous step').click()
  assert.equal(await signals.count(), 0)
  await button('Jump to #4').click()
  await board.locator('article[data-seq="4"][data-highlighted="true"]').waitFor()
  await tab('Overview').click()
  await page
    .getByRole('region', { name: 'Milestones' })
    .getByText(/default workspace mode/)
    .waitFor()
  await record('overview')
  await tab('Members').click()
  await board.getByRole('button', { name: '@verifier', exact: true }).waitFor()
  await record('members')
  await button('@commands').click()
  const chat = page.getByRole('tab', { name: /^commands/, selected: true })
  await chat.waitFor()
  await page.getByRole('button', { name: /updates .*#2.*#5/ }).waitFor()
  await record('member-chat')
  await chat.getByRole('button', { name: 'Close' }).click()
  await tab('Board').click()
  await openSlash('/')
  await page.getByRole('option', { name: /^swarmit / }).waitFor()
  assert.equal(await page.getByRole('option', { name: /^beat / }).count(), 0)
  await clearSlash()
  const swarmitOption = await discover('/', 'swarmit')
  await swarmitOption.click()
  await input.press('End')
  await input.press('Enter')
  const bareCard = page.getByRole('button', {
    name: /Swarm Launch.*Swarm activated|Swarm 协作启动.*已激活 Swarm 协作/,
  })
  await bareCard.waitFor()
  assert.match(await bareCard.innerText(), /\/swarmit \[goal\]/)
  sent.say('Defaults checked.')
  wake.call('read_board', { since: 1 })
  const unread = await model.next('commands')
  assert(unread.result.includes(request))
  unread.call('post_message', {
    to: ['@verifier'],
    text: '@verifier [done] /swarmit activates coordination in a root session.',
  })
  ;(await model.next('commands')).say('Command checked.')
  verifier.call('read_board', { since: 0 })
  const checks = await model.next('verifier')
  assert(checks.result.includes(progress) && checks.result.includes('/swarmit activates'))
  checks.call('post_message', { to: ['@coordinator'], text: verified })
  ;(await model.next('verifier')).say('Review complete.')
  const follow = await model.next('coordinator')
  assert(follow.text.some((t) => t.includes(verified)))
  follow.call('read_board', { since: 3 })
  const findings = await model.next('coordinator')
  assert(findings.result.includes(verified))
  findings.call('post_message', { to: [], text: '[done] ' + summary })
  const finish = await model.next('coordinator')
  assert.match(finish.result, /"seq":8/)
  finish.say(summary)
  await post(8).getByText(summary).waitFor()
  await checkPanel(page, { status: 'done', text: 'Finished', time: '#8' }, record, 'panel-done')
  await bar.waitFor({ state: 'hidden' })
  await button('Collapse right sidebar').click()
  await send('Can we continue a normal conversation?')
  const response = await checkHistoricalWorker(model, 'live')
  response.say('Yes, the review is complete.')
  await text('Yes, the review is complete.').waitFor()
  await input.click()
  await input.fill('/beat Check retired alias.')
  await input.press('Escape')
  await input.press('Enter')
  const retiredAlias = await model.next('coordinator')
  assert(
    retiredAlias.fresh.some((line) => line.includes('/beat Check retired alias.')),
    'Expected /beat text to pass through as ordinary chat',
  )
  assert(!retiredAlias.tools.includes('swarm'), '/beat must not reopen a finished swarm')
  assert(retiredAlias.tools.includes('subagent'))
  retiredAlias.say('Handled /beat as ordinary chat.')
  await text('Handled /beat as ordinary chat.').waitFor()
  assert.equal(await bar.count(), 0)
  assert.equal(await page.getByRole('button', { name: '/beat', exact: true }).count(), 0)
  model.idle()
  await record('finished')
}

async function noCommand(page: Page) {
  const { clearSlash, openSlash } = view(page)
  await openSlash('/')
  await page.getByRole('option', { name: /^Compact / }).waitFor()
  assert.equal(await page.getByRole('option', { name: /^swarmit / }).count(), 0)
  assert.equal(await page.getByRole('option', { name: /^beat / }).count(), 0)
  await clearSlash()
}

export async function toggle(page: Page, record: Evidence) {
  const { button, enabled, clearSlash, discover } = view(page)
  const disabled = page.getByRole('switch', {
    name: 'Enable SwarmBeat',
    checked: false,
    disabled: false,
  })
  await button('Plugins').click()
  await selectSwarmBeatPlugin(page)
  await enabled.click()
  await disabled.waitFor()
  await record('disabled')
  await button('New session').filter({ hasText: 'New Session' }).click()
  await noCommand(page)
  await button('Plugins').click()
  await selectSwarmBeatPlugin(page)
  await disabled.click()
  await page
    .getByRole('switch', { name: 'Enable SwarmBeat', checked: true, disabled: false })
    .waitFor()
  await button('New session').filter({ hasText: 'New Session' }).click()
  await discover()
  assert.equal(await page.getByRole('option', { name: /^beat / }).count(), 0)
  await clearSlash()
  await openOriginal(page)
  await checkPanel(
    page,
    { status: 'done', text: 'Finished', time: '#8' },
    record,
    'panel-re-enabled',
  )
  await record('re-enabled')
}

async function openOriginal(page: Page) {
  const { button, board, tab, bar } = view(page)
  const workspace = page
    .getByRole('treeitem', { name: /^Review\b/ })
    .and(page.locator('[aria-expanded]'))
  const expanded = workspace.and(page.locator('[aria-expanded="true"]'))
  const session = page.getByRole('treeitem', { name: /README review/ })
  await workspace.waitFor()
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if ((await workspace.getAttribute('aria-expanded')) === 'false') {
      await workspace.click()
    }
    let ready = false
    try {
      await expanded.waitFor({ timeout: 2000 })
      await session.waitFor({ timeout: 2000 })
      ready = true
    } catch {
      ready = false
    }
    if (ready) break
  }
  await session.click()
  await button('/swarmit').click()
  await tab('Board').click()
  await board.locator('article[data-seq="8"]').getByText(summary).waitFor()
  await board
    .locator('article[data-seq="1"]')
    .getByText(prompts.commands, { exact: false })
    .waitFor()
  assert.equal(await bar.count(), 0)
}

export async function history(page: Page, model: Provider, record: Evidence) {
  const { button, board, activate, bar, text } = view(page)
  await openOriginal(page)
  await checkPanel(page, { status: 'done', text: 'Finished', time: '#8' }, record, 'panel-history')
  await record('history')
  await button('Collapse right sidebar').click()
  await view(page).send('Verify an inactive worker after restart.')
  const response = await checkHistoricalWorker(model, 'restart')
  response.say('Checked after restart.')
  await text('Checked after restart.').waitFor()
  const again = '/swarmit Recheck the previous review.'
  await activate(again)
  const reopened = await model.next('coordinator')
  assert.equal(reopened.text.filter((t) => t === again).length, 1)
  assert.equal(reopened.tools.filter((t) => t === 'swarm').length, 1)
  await button('/swarmit').nth(1).click()
  await board.waitFor()
  await view(page).tab('Board').click()
  const followToggle = board.getByRole('button', { name: /^(Following|Follow paused)$/ })
  await followToggle.waitFor()
  if ((await followToggle.getAttribute('aria-pressed')) === 'false') {
    await followToggle.click()
  }
  await board
    .locator('article[data-seq="9"]')
    .getByText(/reopened/)
    .waitFor()
  await record('reopened')
  reopened.call('read_board', { since: 8 })
  const second = await model.next('coordinator')
  assert.match(second.result, /reopened/)
  second.call('post_message', { to: ['@verifier'], text: '@verifier Recheck the previous review.' })
  const delegated = await model.next('coordinator')
  assert.match(delegated.result, /"seq":10/)
  delegated.say('Verifier is rechecking the previous review.')
  const recheck = await model.next('verifier')
  assert(recheck.text.some((t) => t.includes('Recheck the previous review.')))
  await bar.getByText(/Coordinator waiting/).waitFor()
  recheck.call('read_board', { since: 8 })
  const recheckBoard = await model.next('verifier')
  assert(recheckBoard.result.includes('Recheck the previous review.'))
  recheckBoard.call('post_message', {
    to: ['@coordinator'],
    text: '@coordinator [done] Recheck confirmed.',
  })
  ;(await model.next('verifier')).say('Recheck complete.')
  const confirmed = await model.next('coordinator')
  assert(confirmed.text.some((t) => t.includes('Recheck confirmed.')))
  confirmed.call('read_board', { since: 10 })
  const rechecked = await model.next('coordinator')
  assert(rechecked.result.includes('Recheck confirmed.'))
  rechecked.call('post_message', { to: [], text: '[done] Verifier only attempt.' })
  const verifierOnlyRejected = await model.next('coordinator', true)
  assert.match(verifierOnlyRejected.result, /Delegate this round to a task worker/i)
  verifierOnlyRejected.call('post_message', {
    to: ['@defaults'],
    text: '@defaults Complete the recheck.',
  })
  const workerDelegated = await model.next('coordinator')
  assert.match(workerDelegated.result, /"seq":12/)
  workerDelegated.say('Defaults worker is completing the recheck.')
  const workerRecheck = await model.next('defaults')
  workerRecheck.call('read_board', { since: 8 })
  const workerBoard = await model.next('defaults')
  assert(workerBoard.result.includes('Complete the recheck.'))
  workerBoard.call('post_message', {
    to: ['@coordinator'],
    text: '@coordinator [done] Worker recheck confirmed.',
  })
  ;(await model.next('defaults')).say('Worker recheck complete.')
  const workerConfirmed = await model.next('coordinator')
  assert(workerConfirmed.text.some((t) => t.includes('Worker recheck confirmed.')))
  workerConfirmed.call('read_board', { since: 12 })
  const readyToClose = await model.next('coordinator')
  assert(readyToClose.result.includes('Worker recheck confirmed.'))
  readyToClose.call('post_message', { to: [], text: '[done] Review confirmed.' })
  const closed = await model.next('coordinator')
  assert.match(closed.result, /"seq":14/)
  closed.say('The second review is complete.')
  await board.locator('article[data-seq="14"]').getByText('Review confirmed.').waitFor()
  await text('The second review is complete.').waitFor()
  await bar.waitFor({ state: 'hidden' })
  model.idle()
}

export async function uninstalled(page: Page, model: Provider, record: Evidence) {
  const { button, input, text, idleComposer } = view(page)
  await button('Plugins').click()
  const pluginNav = page.getByRole('navigation', { name: 'Plugin navigation' })
  await button('View Voice input')
    .or(pluginNav.getByRole('button', { name: 'Voice input', exact: true }))
    .first()
    .waitFor()
  assert.equal(await page.getByRole('switch', { name: 'Enable SwarmBeat' }).count(), 0)
  assert.equal(await pluginNav.getByRole('button', { name: 'SwarmBeat', exact: true }).count(), 0)
  await button('New session').filter({ hasText: 'New Session' }).click()
  await noCommand(page)
  await idleComposer.waitFor()
  await input.click()
  await page.keyboard.insertText('Ready for a new task?')
  await button('Send message').click()
  const normal = await model.next('coordinator')
  assert(normal.text.includes('Ready for a new task?'))
  assert(normal.tools.includes('subagent') && !normal.tools.includes('swarm'))
  normal.say('Ready for a new task.')
  await text('Ready for a new task.').waitFor()
  await idleComposer.waitFor()
  model.idle()
  await record('uninstalled')
}
