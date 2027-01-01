import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import type { Provider } from './provider.ts'
import { view } from './scenario.ts'

export async function sendTell(page: Page, args: string) {
  const { input } = view(page)
  await input.click()
  await input.fill('/tell')
  await input.press('End')
  await page
    .getByRole('option', { name: /^tell / })
    .first()
    .click()
  await input.press('End')
  await page.keyboard.insertText(' ' + args)
  await input.press('Enter')
}

export async function verifyTell(
  page: Page,
  model: Provider,
  record: (name: string) => Promise<void>,
) {
  const { activate, button, idleComposer, send, text } = view(page)
  const brief = 'Read the board and wait for direct instructions without posting.'
  model.registerPrompt('doc-worker', brief)
  await button('New session').filter({ hasText: 'New Session' }).click()
  await button('Choose workspace').getByText('Review', { exact: true }).waitFor()
  await send('Prepare a read-only documentation check.')
  ;(await model.next('coordinator')).say('Ready to check documentation.')
  await text('Ready to check documentation.').waitFor()
  await activate('/swarmit Keep doc-worker available for direct instructions.')
  const lead = await model.next('coordinator')
  lead.call('swarm', { action: 'add', name: 'doc-worker', brief })
  const worker = await model.next('doc-worker')
  worker.call('read_board', { since: 0 })
  const initial = await model.next('doc-worker')
  assert.match(initial.result, /"head":1/)
  initial.call('swarm_wait', { since: 1, mentions_only: true })
  await button('@doc-worker waiting').waitFor()
  ;(await model.next('coordinator')).say('The documentation worker is ready.')
  await text('The documentation worker is ready.').waitFor()
  await idleComposer.waitFor()
  model.idle()

  const body = '唤醒等待'
  const pane = page.locator('[data-sidebar-chat]')
  const bubble = pane.getByRole('article', { name: /You.*@doc-worker.*#2/ })
  const receipt = button('Open chat with @doc-worker')
  await sendTell(page, 'doc-worker ' + body)
  const delivered = await model.next('doc-worker')
  assert(delivered.fresh.some((line) => line.includes(body)))
  delivered.call('read_board', { since: 1 })
  const read = await model.next('doc-worker')
  assert.match(read.result, /"head":2/)
  assert(read.result.includes('[user] @doc-worker ' + body))
  read.call('swarm_wait', { since: 2, mentions_only: true })
  await button('@doc-worker waiting').waitFor()
  await receipt.waitFor()
  await bubble.getByText(body, { exact: true }).waitFor()
  await record('tell-delivered')
  await button('Collapse right sidebar').click()
  await bubble.waitFor({ state: 'hidden' })
  await page
    .locator('[data-chat-flow-kind="command"]')
    .filter({ has: receipt })
    .getByText(body, { exact: true })
    .waitFor()
  await receipt.click()
  await bubble.waitFor()
  assert.equal(await bubble.count(), 1)
  await button('Collapse right sidebar').click()
  await idleComposer.waitFor()
  model.idle()
  return { coordinator: lead.sizes, worker: worker.sizes }
}
