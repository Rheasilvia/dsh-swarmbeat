import { isDeepStrictEqual } from 'node:util'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SwarmMemberRecord } from '@shared'

interface Session {
  readonly id: string
  readonly header: { readonly isSeeded: boolean }
  readonly inheritedEventCount: number
  snapshotEvents(): readonly SessionEvent[]
}

type Member = Pick<SwarmMemberRecord, 'name' | 'role' | 'dsh_session_id' | 'fork_of'>

function comparePrefix(source: Session, inherited: readonly SessionEvent[]) {
  const events = source.snapshotEvents()
  const size = events.findLastIndex((event) => event.type === 'turn/end') + 1
  return {
    size,
    same: size === inherited.length && isDeepStrictEqual(events.slice(0, size), inherited),
  }
}

export function observeForks() {
  const sessions = new Map<string, Session>()
  const comparisons = new Map<string, Map<string, ReturnType<typeof comparePrefix>>>()

  function created(session: Session) {
    const inherited = session.snapshotEvents().slice(0, session.inheritedEventCount)
    const sources = new Map<string, ReturnType<typeof comparePrefix>>()
    for (const [id, source] of sessions) sources.set(id, comparePrefix(source, inherited))
    comparisons.set(session.id, sources)
    sessions.set(session.id, session)
  }

  function evidence(roster: readonly Member[]) {
    const ids = new Map(roster.map((member) => [member.name, member.dsh_session_id]))
    return roster
      .filter((member) => member.role !== 'coordinator')
      .map((member) => {
        const session = member.dsh_session_id && sessions.get(member.dsh_session_id)
        if (!session) throw new Error('Missing worker session')
        const source = ids.get(member.fork_of ?? 'coordinator')
        const prefix = source && comparisons.get(session.id)?.get(source)
        return {
          name: member.name,
          role: member.role,
          fork_of: member.fork_of,
          seeded: session.header.isSeeded === true,
          inheritedEventCount: session.inheritedEventCount,
          sourcePrefixSize: prefix ? prefix.size : null,
          samePrefix: prefix
            ? prefix.same &&
              prefix.size === session.inheritedEventCount &&
              (member.fork_of === null || prefix.size > 0)
            : null,
        }
      })
  }

  return { created, evidence }
}
