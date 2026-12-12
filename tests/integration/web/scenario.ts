import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import type { Provider } from './provider.ts'

export const goal =
  '/beat 请两名工作者分别只读核对 README 的命令和配置默认值，由验证者复核，最后汇总差异。'
export const sessionTitle = 'README review'
export const prompts = {
  commands: 'Check the activation command in README.',
  defaults: 'Check the default workspace mode.',
  verifier: 'Review both findings independently.',
}
export type Evidence = (step: string) => Promise<void>

export function view(page: Page) {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const input = page.locator('[data-composer-input][contenteditable="true"]').first()
  const text = (name: string) => page.getByText(name, { exact: true })
  const tab = (name: string) => page.getByRole('tab', { name, exact: true })
  const send = async (message: string) => {
    await input.fill(message)
    await input.press('Enter')
  }
  const discover = async () => {
    await input.fill('/beat')
    const option = page.getByRole('option', { name: /^beat / })
    await option.waitFor()
    return option
  }
  const activate = async (message: string) => {
    await (await discover()).click()
    await input.press('End')
    await page.keyboard.insertText(' ' + message.slice(6))
    await input.press('Enter')
  }
  const enabled = page.getByRole('switch', { name: 'Enable SwarmBeat', checked: true })
  const bar = page.getByRole('region', { name: 'Swarm (Running)' })
  const board = page.getByRole('region', { name: 'Swarm Board', exact: true })
  return { button, input, text, tab, send, discover, activate, enabled, bar, board }
}

export async function startReview(
  page: Page,
  workspace: string,
  model: Provider,
  record: Evidence,
) {
  const { button, enabled, send, activate, text, bar } = view(page)
  await button('Plugins').click()
  await enabled.waitFor()
  await record('enabled')
  await button('New session').first().click()
  await button('Add workspace').click()
  await button('Edit path').click()
  const path = page.getByRole('textbox', { name: 'Edit path' })
  await path.fill(workspace)
  await path.press('Enter')
  await button('Open').click()
  await send('Ready for a read-only review?')
  const first = await model.next('coordinator')
  assert(first.tools.includes('subagent'))
  assert(!first.tools.includes('swarm'))
  first.say('Ready.')
  await text('Ready.').waitFor()
  await activate(goal)
  const root = await model.next('coordinator')
  assert.equal(root.text.filter((t) => t === goal).length, 1)
  assert(!root.tools.includes('post_message'))
  await button('/beat').waitFor()
  assert.equal(await bar.count(), 0)
  await record('goal')
  root.call('swarm', { action: 'add', name: 'commands', brief: prompts.commands })
  const worker = await model.next('commands')
  worker.call('read_board', { since: 0 })
  const read = await model.next('commands')
  assert.match(read.result, /"head":1/)
  read.call('swarm_wait', { since: 1, mentions_only: true })
  await button('@commands waiting').waitFor()
  await record('parked')
}
