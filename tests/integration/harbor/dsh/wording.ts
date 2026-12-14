import { createHash } from 'node:crypto'
import type { Member } from './context.ts'
import type { SwarmMemberRole } from '@shared'

export interface RoleEdit {
  role: SwarmMemberRole
  before: string
  after: string
}

interface Section {
  name: string
  text: string
}

interface Presentation {
  sections: readonly Section[]
}

interface Call {
  sessionId?: string
  messages: readonly { role: string; content: readonly { type: string; text?: string }[] }[]
  tools?: readonly { name: string; deferLoading?: boolean }[]
}

export interface WordingContext {
  'llm/stream': (request: Call, next: () => unknown) => unknown
  'system-prompt/assemble': (
    input: Presentation,
    context: { agent: { session: { id: string } } },
    next: () => Promise<Presentation>,
  ) => Promise<Presentation>
}

interface Observer {
  on<K extends keyof WordingContext>(event: K, listener: WordingContext[K]): void
}

function identify(root: boolean, sections: readonly Section[]) {
  const runtimes = sections.filter((section) => section.name === 'agy-swarm:runtime')
  if (runtimes.length > 1) throw new Error('Ambiguous runtime section')
  const runtime = runtimes[0]
  if (root && !runtime) return { name: 'coordinator', role: 'coordinator' } as const
  const match =
    /^## Instance Identity\n\nYou are \*\*@([^*]+)\*\* \(effective role: `(\w+)`\)\./.exec(
      runtime?.text ?? '',
    )
  const name = match?.[1]
  const role = match?.[2]
  if (
    !root &&
    name &&
    name !== 'coordinator' &&
    (role === 'worker' || role === 'verifier' || role === 'monitor' || role === 'narrator')
  ) {
    return { name, role } as const
  }
  throw new Error('Invalid member identity')
}

function replacePassages(text: string, edits: readonly RoleEdit[]) {
  const ranges = edits
    .map(({ before, after }) => {
      const start = text.indexOf(before)
      if (!before.trim() || !after.trim() || start < 0 || start !== text.lastIndexOf(before)) {
        throw new Error('Protocol passage must match exactly once')
      }
      return { start, end: start + before.length, after }
    })
    .sort((a, b) => a.start - b.start)
  let cursor = 0
  let output = ''
  let untouched = ''
  for (const { start, end, after } of ranges) {
    if (cursor > start) throw new Error('Overlapping protocol edits')
    untouched += text.slice(cursor, start)
    output += text.slice(cursor, start) + after
    cursor = end
  }
  if (!(untouched + text.slice(cursor)).trim()) throw new Error('Complete protocol override')
  return output + text.slice(cursor)
}

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

interface Protocol {
  name: string
  role: SwarmMemberRole
  source: string
  text: string
}

function evidence(request: Call, protocol: Protocol) {
  const systems = request.messages.flatMap((message, position) => {
    if (message.role !== 'system') return []
    const text = message.content
      .map((part) => part.text)
      .filter(Boolean)
      .join('\n\n')
    return text.includes(protocol.text) ? [{ text, position }] : []
  })
  const system = systems.at(-1)
  if (!system || system.text.indexOf(protocol.text) !== system.text.lastIndexOf(protocol.text)) {
    throw new Error('Missing or ambiguous protocol in DSH system message')
  }
  return {
    member: protocol.name,
    role: protocol.role,
    sha256: digest(protocol.text),
    source_sha256: digest(protocol.source),
    system_sha256: digest(system.text),
    offset: Array.from(system.text.slice(0, system.text.indexOf(protocol.text))).length,
    count: Array.from(protocol.text).length,
    position: system.position,
    tools: request.tools?.filter((tool) => !tool.deferLoading).map((tool) => tool.name),
  }
}

export function observeHarborWording(
  ctx: Observer,
  rootSession: string,
  edits: readonly RoleEdit[],
) {
  const sessions = new Map<string, Protocol>()
  const calls: ReturnType<typeof evidence>[] = []
  let invalid = false

  ctx.on('system-prompt/assemble', async (_, { agent }, next) => {
    const presentation = await next()
    const id = agent.session.id
    const targets = presentation.sections.filter((section) => section.name === 'agy-swarm:protocol')
    if (id === rootSession && !sessions.has(id) && !targets.length) return presentation
    try {
      const { name, role } = identify(id === rootSession, presentation.sections)
      const original = targets[0]
      if (!original || targets.length !== 1) throw new Error('Expected one protocol section')
      const text = replacePassages(
        original.text,
        edits.filter((edit) => edit.role === role),
      )
      sessions.set(id, { name, role, source: original.text.trim(), text: text.trim() })
      const sections = presentation.sections.map((section) =>
        section === original ? { ...section, text } : section,
      )
      return { ...presentation, sections }
    } catch (error) {
      invalid = true
      throw error
    }
  })

  ctx.on('llm/stream', (request, next) => {
    if (!request.tools?.some(({ name }) => name === 'swarm')) return next()
    try {
      const protocol = request.sessionId && sessions.get(request.sessionId)
      if (!protocol) throw new Error('Missing DSH assembly for swarm request')
      calls.push(evidence(request, protocol))
    } catch (error) {
      invalid = true
      throw error
    }
    return next()
  })

  return (roster: readonly Member[]) => {
    if (invalid || !calls.length) throw new Error('Invalid DSH wording')
    for (const [id, protocol] of sessions) {
      if (!roster.some((member) => member.dsh_session_id === id && member.name === protocol.name)) {
        throw new Error('Wrong DSH member')
      }
    }
    return calls
  }
}
