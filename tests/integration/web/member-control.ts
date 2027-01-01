import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import { z } from 'zod'
import type { Provider } from './provider.ts'
import { view } from './scenario.ts'
import { sendTell } from './tell.ts'

const toolSchema = z.object({
  description: z.string(),
  input_schema: z.object({
    required: z.array(z.string()).optional(),
    properties: z.record(
      z.string(),
      z.object({
        description: z.string().optional(),
        enum: z.array(z.string()).optional(),
      }),
    ),
  }),
})

export async function verifyMemberControl(
  page: Page,
  model: Provider,
  record: (name: string) => Promise<void>,
) {
  const { bar, board, button, idleComposer, send, tab, text } = view(page)
  const next = () => model.next('coordinator')
  async function finish(message: string) {
    const reply = await next()
    reply.say(message)
    await text(message).waitFor()
    await idleComposer.waitFor()
    model.idle()
  }
  async function park(name: string, since: number) {
    const worker = await model.next(name)
    const props = toolSchema.parse(worker.definition('swarm')).input_schema.properties
    assert(!props['instruction'])
    assert(!props['action']?.enum?.includes('stop'))
    if (name === 'verifier') {
      assert(!props['name'])
      assert.match(props['action']?.description ?? '', /own model/i)
    } else {
      assert.match(props['name']?.description ?? '', /Required for add\/kill\./)
    }
    worker.call('read_board', { since })
    const read = await model.next(name)
    const head = Number(/"head":(\d+)/u.exec(read.result)?.[1])
    assert(head > since, read.result)
    read.call('swarm_wait', { since: head, mentions_only: true })
    await button('@' + name + ' waiting').waitFor()
    return head
  }
  async function stop(name: string, instruction: string) {
    await send(instruction)
    const order = await next()
    assert(order.fresh.some((line) => line.includes(instruction)))
    const schema = toolSchema.parse(order.definition('swarm'))
    const fields = (tool: string) =>
      toolSchema.parse(order.definition(tool)).input_schema.properties
    assert.match(
      fields('post_message')['to']?.description ?? '',
      /board wake after restart.*pending review this round.*task_id.*direct user/i,
    )
    assert.match(
      fields('swarm_task')['owner']?.description ?? '',
      /verifier cannot own.*assign_reviewer.*reviewer_id.*post_message/i,
    )
    const read = fields('read_board')
    for (const [key, field] of Object.entries(read)) assert(field.description?.trim(), key)
    assert.match(read['direction']?.description ?? '', /requires member.*default either/i)
    const { properties, required } = schema.input_schema
    assert.deepEqual(required, ['action'])
    assert.match(
      properties['name']?.description ?? '',
      /Required for add\/stop\/interrupt\/resume\/kill\/retire\./,
    )
    for (const [key, field] of Object.entries(properties)) assert(field.description?.trim(), key)
    assert.match(properties['n']?.description ?? '', /1.*-1/)
    assert.match(properties['model']?.description ?? '', /self.*inherit/i)
    for (const action of ['stop', 'interrupt', 'resume', 'kill', 'retire'])
      assert(properties['action']?.enum?.includes(action))
    assert.match(schema.description, /waiting.*offline.*post_message.*interrupt.*resume/i)
    assert.match(schema.description, /resume only a manual pause.*stopped member/i)
    assert.match(
      schema.description,
      /explicit user request.*post_message directly.*do not create or change tasks.*standby/i,
    )
    assert.match(
      properties['instruction']?.description ?? '',
      /stop.*interrupt.*waiting.*verbatim.*never include prior messages.*board text/i,
    )
    assert.match(properties['brief']?.description ?? '', /interrupt.*restart.*resume/i)
    assert.match(properties['action']?.description ?? '', /permanent.*confirm/i)
    assert(!properties['reason'])
    order.call('swarm', { action: 'stop', name, instruction })
    const result = await model.next('coordinator', null)
    assert(!result.isError, result.result)
    assert.match(result.result, /"state":"stopped"/u)
    assert.match(result.result, /"ok":true/u)
    return result
  }

  const brief = 'Stay available for future read-only reviews.'
  model.registerPrompt('verifier', brief)
  await send('Add a verifier and leave it waiting for instructions.')
  ;(await next()).call('swarm', { action: 'add', role: 'verifier', name: 'verifier', brief })
  const since = await park('verifier', 0)
  await finish('Verifier ready.')
  const offline = await stop('verifier', '@verifier 停止')
  offline.say('Verifier offline.')
  await text('Verifier offline.').waitFor()
  await idleComposer.waitFor()
  model.idle()

  const stopped = await stop('doc-worker', '@doc-worker 停止并唤醒 @verifier 进入等待状态')
  stopped.call('post_message', { to: ['@verifier'], text: '只读待命。' })
  await park('verifier', since)
  await finish('Documentation worker offline. Verifier waiting.')
  await button('Open Swarm Board').click()
  await tab('Members').click()
  for (const [name, state] of [
    ['@doc-worker', 'stopped'],
    ['@verifier', 'waiting'],
  ] as const) {
    const member = board.getByRole('button', { name, exact: true })
    await member.locator('..').getByText(state, { exact: true }).waitFor()
  }
  await record('member-control')
  await button('Collapse right sidebar').click()
  await board.waitFor({ state: 'hidden' })
  await sendTell(page, 'doc-worker 继续等待')
  const revived = await park('doc-worker', 2)
  const chat = page.locator('[data-sidebar-chat]')
  const receipt = chat.getByRole('article', {
    name: new RegExp('You.*@doc-worker.*#' + String(revived)),
  })
  await receipt.getByText('继续等待', { exact: true }).waitFor()
  await button('Collapse right sidebar').click()
  await receipt.waitFor({ state: 'hidden' })
  await idleComposer.waitFor()
  model.idle()

  const instruction = 'The standby check is complete. Finish this swarm.'
  await send(instruction)
  const closing = await next()
  assert(closing.fresh.some((line) => line.includes(instruction)))
  closing.call('post_message', { to: [], text: '[done] Member control verified.' })
  const closed = await next()
  z.object({ ok: z.literal(true), seq: z.literal(revived + 1) }).parse(JSON.parse(closed.result))
  closed.say('Standby verification complete.')
  await text('Standby verification complete.').waitFor()
  await bar.waitFor({ state: 'hidden' })
  await idleComposer.waitFor()
  model.idle()
  return stopped.sizes
}
