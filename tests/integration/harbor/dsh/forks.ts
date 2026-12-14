import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SwarmMemberRecord } from '@shared'

export function snapshotPrefix(agent: Agent) {
  const events = agent.session.snapshotEvents()
  return events.slice(0, events.findLastIndex((event) => event.type === 'turn/end') + 1)
}

export function workerEvidence(
  agents: ReadonlyMap<string, Agent>,
  roster: readonly SwarmMemberRecord[],
  prefix: ReturnType<typeof snapshotPrefix>,
) {
  return roster
    .filter((member) => member.role !== 'coordinator')
    .map((member) => {
      const worker = member.dsh_session_id && agents.get(member.dsh_session_id)
      if (!worker) throw new Error('Missing worker session')
      const session = worker.session
      const inherited = session.snapshotEvents().slice(0, session.inheritedEventCount)
      return {
        name: member.name,
        role: member.role,
        fork_of: member.fork_of,
        seeded: session.header.isSeeded === true,
        inheritedEventCount: session.inheritedEventCount,
        sourcePrefixSize: prefix.length,
        samePrefix: isDeepStrictEqual(inherited, prefix),
      }
    })
}
