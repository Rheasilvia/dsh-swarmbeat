import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { Member } from './context.ts'

interface Transcript {
  readonly session: {
    readonly inheritedEventCount: number
    snapshotEvents(): readonly SessionEvent[]
  }
}

function emptyPage(text: string) {
  try {
    const page: unknown = JSON.parse(text)
    return (
      typeof page === 'object' &&
      page !== null &&
      'ok' in page &&
      page.ok === true &&
      'messages' in page &&
      Array.isArray(page.messages) &&
      !page.messages.length
    )
  } catch {
    return false
  }
}

export function attribution(
  agents: ReadonlyMap<string, Transcript>,
  roster: readonly Member[],
  setup: Readonly<Record<string, number>> = {},
) {
  const counts = {
    empty_read_board_polls: 0,
    park_guard_triggers: 0,
    unauthorized_coordinator_edits: 0,
  }
  for (const member of roster) {
    const agent = member.dsh_session_id && agents.get(member.dsh_session_id)
    if (!agent) return null
    const calls = new Map<string, string>()
    let skip = setup[member.name] ?? 0
    const { session } = agent
    for (const event of session.snapshotEvents().slice(session.inheritedEventCount)) {
      if (skip > 0) {
        if (event.type === 'turn/end') skip--
        continue
      }
      if (event.type === 'user/message') {
        const source = event.data.source
        if (source.kind === 'agy-swarm/board-wake' && source.reason === 'park_guard')
          counts.park_guard_triggers++
      }
      if (event.type === 'tool/call') calls.set(event.data.callId, event.data.name)
      if (event.type !== 'tool/result') continue
      const message = event.data.message
      const tool = calls.get(message.toolCallId)
      calls.delete(message.toolCallId)
      if (!tool || message.isError) continue
      if (
        tool === 'read_board' &&
        message.content.some((p) => p.type === 'text' && emptyPage(p.text))
      )
        counts.empty_read_board_polls++
      if (
        member.name === 'coordinator' &&
        ['write', 'edit', 'multi_edit', 'apply_patch'].includes(tool)
      )
        counts.unauthorized_coordinator_edits++
    }
  }
  return counts
}
