import { expect, it } from 'vitest'
import { assembleSystemPrompt } from '@shared/prompts'
import { observeHarborWording, type WordingContext } from './dsh/wording.ts'

const roles = ['coordinator', 'worker', 'verifier', 'monitor', 'narrator'] as const

function trial(edits: Parameters<typeof observeHarborWording>[2]) {
  const listeners: Partial<Record<string, unknown>> = {}
  const receipt = observeHarborWording(
    {
      on: (event, listener) => {
        listeners[event] = listener
      },
    },
    'root',
    edits,
  )
  return {
    receipt,
    stream(request: Parameters<WordingContext['llm/stream']>[0]) {
      const listener = listeners['llm/stream'] as WordingContext['llm/stream']
      return listener(request, () => 'ok')
    },
    assemble(id: string, sections: readonly { name: string; text: string }[]) {
      const next = Object.freeze({
        sections: Object.freeze(sections),
        variables: { key: 'stable' },
      })
      const assemble = listeners[
        'system-prompt/assemble'
      ] as WordingContext['system-prompt/assemble']
      return assemble(next, { agent: { session: { id } } }, () => Promise.resolve(next))
    },
  }
}

it.each(roles)(
  'selects %s before first-turn roster admission and preserves section metadata',
  async (role) => {
    const name = role === 'coordinator' ? role : 'owner'
    const id = role === 'coordinator' ? 'root' : 'child'
    const { sections } = assembleSystemPrompt({ name, role })
    const original = sections[0]
    if (!original) throw new Error('Missing protocol')
    const before = original.text.split('\n')[0] ?? ''
    const unrelated = { name: 'other', text: before }
    const probe = trial(
      roles.map((target) => ({ role: target, before, after: 'new $& ' + target })),
    )
    const result = await probe.assemble(id, [unrelated, ...sections])
    expect(result).toEqual({
      variables: { key: 'stable' },
      sections: [
        unrelated,
        { ...original, text: 'new $& ' + role + original.text.slice(before.length) },
        ...sections.slice(1),
      ],
    })
  },
)

it.each(['missing', 'ambiguous', 'aaa', 'whole passage', 'wrong member', 'duplicate section'])(
  'rejects %s targets at assembly',
  async (failure) => {
    const { sections } = assembleSystemPrompt({ role: 'worker', name: 'owner' })
    const protocol = { name: 'agy-swarm:protocol', text: 'aaa hello two hello' }
    const probe = trial([
      {
        role: 'worker',
        before:
          failure === 'missing'
            ? 'absent'
            : failure === 'ambiguous'
              ? 'hello'
              : failure === 'aaa'
                ? 'aa'
                : failure === 'whole passage'
                  ? protocol.text
                  : 'two',
        after: 'fresh',
      },
    ])
    const target = failure === 'duplicate section' ? [protocol, protocol] : [protocol]
    const id = failure === 'wrong member' ? 'root' : 'child'
    await expect(probe.assemble(id, [...target, ...sections.slice(1)])).rejects.toThrow()
  },
)

it('rejects a complete-prompt override before streaming even when a user quotes the protocol', async () => {
  const probe = trial([])
  const { sections } = assembleSystemPrompt({ role: 'coordinator', name: 'coordinator' })
  await probe.assemble('root', sections)
  const messages = [
    { role: 'system', content: [{ type: 'text', text: 'Complete prompt' }] },
    {
      role: 'user',
      content: [
        { type: 'text', text: '<system-reminder>\n' + sections[0]?.text + '\n</system-reminder>' },
      ],
    },
  ]
  expect(() => probe.stream({ sessionId: 'root', messages, tools: [{ name: 'swarm' }] })).toThrow(
    /system/,
  )
  expect(() => probe.receipt([])).toThrow()
})

it('retains DSH paragraph boundaries when the host emits one content block per section', async () => {
  const probe = trial([])
  await probe.assemble('root', [{ name: 'agy-swarm:protocol', text: 'Root' }])
  probe.stream({
    sessionId: 'root',
    messages: [
      {
        role: 'system',
        content: [
          { type: 'text', text: 'Lead' },
          { type: 'text', text: 'Root' },
        ],
      },
    ],
    tools: [{ name: 'swarm' }],
  })
  expect(probe.receipt([{ name: 'coordinator', dsh_session_id: 'root' }])[0]).toMatchObject({
    offset: 6,
    count: 4,
    role: 'coordinator',
    position: 0,
  })
})

it('omits retired sections from the digest of a later DSH system update', async () => {
  const probe = trial([])
  await probe.assemble('root', [{ name: 'agy-swarm:protocol', text: 'Root' }])
  probe.stream({
    sessionId: 'root',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'Earlier request' }] },
      {
        role: 'system',
        content: [
          { type: 'text', text: 'Root' },
          { type: 'text', text: '' },
        ],
      },
    ],
    tools: [{ name: 'swarm' }],
  })
  const [call] = probe.receipt([{ name: 'coordinator', dsh_session_id: 'root' }])
  expect(call?.system_sha256).toBe(call?.sha256)
  expect(call?.position).toBe(1)
})
