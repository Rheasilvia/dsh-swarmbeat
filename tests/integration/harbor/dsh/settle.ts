import { setTimeout as sleep } from 'node:timers/promises'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Swarm } from './context.ts'

export function hasPendingWake(wake: unknown) {
  if (
    typeof wake !== 'object' ||
    wake === null ||
    !('pending' in wake) ||
    !(wake.pending instanceof Set) ||
    !('timers' in wake) ||
    !(wake.timers instanceof Map)
  )
    throw new Error('Unsupported SwarmBeat wake evidence')
  return wake.pending.size > 0 || wake.timers.size > 0
}

function idleSnapshot(agents: ReadonlyMap<string, Agent>, swarm: Swarm) {
  if (hasPendingWake(swarm.wake)) return
  const roster = new Map(swarm.board.allMembers().map((member) => [member.name, member]))
  const live = swarm.board
    .graph()
    .nodes.filter(({ state }) => state !== 'killed' && state !== 'stopped')
  if (!live.some(({ id }) => id === 'coordinator')) return
  const snapshot = []
  for (const { id: name, state } of live) {
    const id = roster.get(name)?.dsh_session_id
    if (!id || state !== 'waiting') return
    const agent = agents.get(id)
    if (agent?.status !== 'idle') return
    snapshot.push([id, agent.session.snapshotEvents().length])
  }
  return JSON.stringify(snapshot)
}

export async function settle(
  agents: ReadonlyMap<string, Agent>,
  swarm: Swarm,
  deadline: number,
  graceMs: number,
) {
  let idleSince = 0
  let last: string | undefined
  while (Date.now() < deadline) {
    if (swarm.board.finished) return 'finished'
    const current = idleSnapshot(agents, swarm)
    if (!current || current !== last) idleSince = Date.now()
    else if (Date.now() - idleSince >= graceMs) return 'stalled_without_done'
    last = current
    await sleep(100)
  }
  return 'timeout'
}
