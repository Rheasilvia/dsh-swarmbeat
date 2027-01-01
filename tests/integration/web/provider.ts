import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { json } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import { sessionTitle, prompts } from './scenario.ts'

const requestSchema = z.object({
  model: z.string().optional(),
  thinking: z.object({ type: z.string() }).optional(),
  output_config: z.object({ effort: z.string().optional() }).optional(),
  messages: z.array(
    z.object({
      role: z.string(),
      content: z.array(
        z.object({
          type: z.string().optional(),
          tool: z.object({ name: z.string() }).optional(),
          text: z.string().optional(),
          is_error: z.boolean().optional(),
          content: z.array(z.object({ text: z.string() })).optional(),
        }),
      ),
    }),
  ),
  tools: z.array(z.looseObject({ name: z.string() })).default([]),
})

type Actor = 'coordinator' | keyof typeof prompts | (string & {})
type Input = Record<string, unknown>

function respond(response: ServerResponse, name: string, input?: Input) {
  const id = randomUUID()
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  const events = [
    {
      type: 'message_start',
      message: { id, model: 'test-model', usage: { input_tokens: 5, output_tokens: 0 } },
    },
    {
      type: 'content_block_start',
      index: 0,
      content_block: input
        ? { type: 'tool_use', name, id, input: {} }
        : { type: 'text', text: name },
    },
    ...(input
      ? [
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
          },
        ]
      : []),
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: input ? 'tool_use' : 'end_turn' },
      usage: { output_tokens: 2 },
    },
    { type: 'message_stop' },
  ]
  response.end(events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join(''))
}

export function requestActor(
  text: readonly string[],
  extraPrompts: ReadonlyMap<string, string>,
): Actor {
  const assignments = text.map((line) => {
    const [first, second] = line.split('\n\n', 2)
    return first?.startsWith('[board] From @') && first.includes('post_message.to=')
      ? second
      : first
  })
  for (const [name, brief] of Object.entries(prompts)) {
    if (assignments.includes('@' + name + ' ' + brief)) return name
  }
  for (const [name, brief] of extraPrompts) {
    const addressed = '@' + name + ' ' + brief
    if (assignments.includes(addressed) || assignments.includes(brief)) return name
    if (
      text.some(
        (line) => line.startsWith('<fork_notice>') && line.split('\n\n').includes(addressed),
      )
    )
      return name
  }
  return 'coordinator'
}

function turn(response: ServerResponse, data: unknown, extraPrompts: ReadonlyMap<string, string>) {
  const { model, thinking, output_config, messages, tools: definitions } = requestSchema.parse(data)
  const tools = definitions.map((t) => t.name)
  const swarm = definitions.find((tool) => tool.name === 'swarm')
  const messagesFromUser = messages.filter((m) => m.role === 'user')
  const text = messagesFromUser.flatMap((m) => m.content.flatMap((c) => (c.text ? [c.text] : [])))
  const last = messagesFromUser.at(-1)?.content ?? []
  const isError = last.some((c) => c.is_error)
  const notice = 'The earlier instructions from agy-swarm:protocol no longer apply.'
  const retired = messages.flatMap((message) =>
    message.content
      .filter((part) => part.text?.includes(notice))
      .map((part) => ({
        role: message.role,
        wrapped: part.text?.includes('<system-reminder>') === true,
      })),
  )
  const result = last.flatMap((c) => c.content?.map((v) => v.text) ?? []).join('')
  const actor = requestActor(text, extraPrompts)
  return {
    actor,
    model,
    effort: output_config?.effort,
    thinkingType: thinking?.type,
    isError,
    retired,
    fresh: last.flatMap((block) => (block.text ? [block.text] : [])),
    text,
    tools,
    definition: (name: string) => {
      const definition = definitions.find((tool) => tool.name === name)
      assert(definition, actor + ' missing ' + name)
      let active = definition['defer_loading'] !== true
      for (const message of messages) {
        if (message.role !== 'system') continue
        for (const part of message.content) {
          if (part.tool?.name !== name) continue
          if (part.type === 'tool_addition') active = true
          if (part.type === 'tool_removal') active = false
        }
      }
      assert(active, actor + ' cannot use ' + name + ' in this request')
      return definition
    },
    sizes: {
      swarmChars: swarm ? JSON.stringify(swarm).length : 0,
      toolsChars: JSON.stringify(definitions).length,
      requestBytes: Buffer.byteLength(JSON.stringify(data)),
    },
    result,
    say: (message: string) => respond(response, message),
    interruptMeter: () => {
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Meter interrupted' },
        }),
      )
    },
    call: (name: string, input: Input) => {
      assert(tools.includes(name), actor + ' missing ' + name)
      respond(response, name, input)
    },
  }
}

export interface BlockedObservation {
  readonly phase: 'live' | 'restart'
  readonly guidance: boolean
  readonly unavailable: boolean
  readonly retired: ReadonlyArray<{ readonly role: string; readonly wrapped: boolean }>
}

export function assertPostFinishIsolation(blocked: readonly BlockedObservation[]): void {
  assert.deepEqual(
    blocked.map(({ phase }) => phase),
    ['live', 'restart'],
  )
  for (const item of blocked) {
    assert(item.guidance, `Missing /swarmit guidance in ${item.phase} send_message result`)
    assert(!item.unavailable, `Generic unavailable error in ${item.phase} send_message result`)
  }
}

export type Provider = Awaited<ReturnType<typeof listen>>
export async function listen() {
  const queue: ReturnType<typeof turn>[] = []
  const extraPrompts = new Map<string, string>()
  const blocked: BlockedObservation[] = []
  let failure: unknown
  const server = createServer((req, res) => {
    void json(req)
      .then((data) => {
        const request = turn(res, data, extraPrompts)
        if (
          !request.tools.length ||
          request.text.some((s) => s.startsWith('Generate the session title'))
        )
          request.say(sessionTitle)
        else queue.push(request)
      })
      .catch((error: unknown) => {
        failure = error
        res.writeHead(400).end()
      })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address === 'object')
  return {
    url: 'http://127.0.0.1:' + address.port,
    blocked,
    registerPrompt(name: string, brief: string) {
      extraPrompts.set(name, brief)
    },
    close() {
      server.close()
      server.closeAllConnections()
    },
    idle() {
      if (failure) throw failure
      assert.equal(
        queue.length,
        0,
        'Unexpected model requests: ' +
          queue
            .map(
              (t) =>
                t.actor +
                ' ' +
                JSON.stringify(t.fresh).slice(0, 150) +
                ' ' +
                t.result.slice(0, 130),
            )
            .join(' | '),
      )
    },
    async nextMatching(
      predicate: (candidate: ReturnType<typeof turn>) => boolean,
      label: string,
      expectError: boolean | null = false,
    ) {
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        if (failure) throw failure
        const index = queue.findIndex(predicate)
        if (index >= 0) {
          const current = queue.splice(index, 1)[0]!
          if (expectError !== null) {
            assert.equal(
              current.isError,
              expectError,
              expectError ? 'Historical worker resumed' : 'DSH rejected the previous tool call',
            )
          }
          return current
        }
        await sleep(25)
      }
      throw new Error(
        'No model turn for ' + label + ' (pending ' + queue.map((t) => t.actor).join(', ') + ')',
      )
    },
    async next(actor: Actor, expectError: boolean | null = false) {
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        if (failure) throw failure
        const index = queue.findIndex((t) => t.actor === actor)
        if (index >= 0) {
          const current = queue.splice(index, 1)[0]!
          if (expectError !== null) {
            assert.equal(
              current.isError,
              expectError,
              expectError ? 'Historical worker resumed' : 'DSH rejected the previous tool call',
            )
          }
          return current
        }
        await sleep(25)
      }
      throw new Error(
        'No model turn for ' + actor + ' (pending ' + queue.map((t) => t.actor).join(', ') + ')',
      )
    },
  }
}
