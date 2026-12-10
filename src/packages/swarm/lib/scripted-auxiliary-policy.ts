import { isMonitorName, isNarratorName, type SwarmMemberRecord } from '#protocol'
import type { SwarmTurnDelivery } from './adapter.ts'
import type { SwarmOrchestrator } from './orchestrator.ts'
import type { PolicyDecision, ScenarioSpec, ScriptedSimulationState } from './scripted-types.ts'

export function decideMonitorTurn(
  orchestrator: SwarmOrchestrator,
  state: ScriptedSimulationState,
  member: SwarmMemberRecord,
  delivery: SwarmTurnDelivery,
  step: number,
): PolicyDecision {
  if (delivery.kind === 'assignment') {
    orchestrator.startMonitorTimer(member.name)
    return {
      text: '',
      calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
      done: false,
    }
  }
  if (step === 0) {
    return {
      text: '',
      calls: [{ name: 'read_board', args: { since: 0, limit: 100 } }],
      done: false,
    }
  }
  if (orchestrator.board.finished) {
    orchestrator.stopMonitorTimer(member.name)
    return { text: '', calls: [], done: true }
  }
  const status = orchestrator.board.status()
  const workers = status.members.filter(
    (m) => !m.killed && m.role === 'worker' && !isMonitorName(m.name) && !isNarratorName(m.name),
  )
  const stalled =
    workers.length > 0 && workers.every((m) => m.state === 'waiting' || m.state === 'stopped')
  if (stalled && !state.monitorAlerted) {
    state.monitorAlerted = true
    const waiting = workers.map((m) => m.name).join(', ')
    return {
      text: '',
      calls: [
        {
          name: 'post_message',
          args: {
            text: `@coordinator [stall] everyone is waiting (${waiting}); no one is coming.`,
          },
        },
      ],
      done: false,
    }
  }
  return {
    text: '',
    calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
    done: false,
  }
}

export function decideNarratorTurn(
  orchestrator: SwarmOrchestrator,
  spec: ScenarioSpec,
  member: SwarmMemberRecord,
  step: number,
): PolicyDecision {
  if (step === 0) {
    return {
      text: '',
      calls: [{ name: 'read_board', args: { since: 0, limit: 200 } }],
      done: false,
    }
  }
  const status = orchestrator.board.status()
  orchestrator.writeView(member.name, {
    version: 1,
    as_of_seq: orchestrator.board.head,
    updated_at: new Date().toISOString(),
    headline: orchestrator.board.title || spec.goal,
    phase: {
      label: orchestrator.board.finished ? 'Done' : 'Running',
      index: orchestrator.board.finished ? 2 : 1,
      total: 2,
    },
    goal: {
      title: orchestrator.board.title || 'Swarm',
      line: orchestrator.board.finished ? 'Complete' : 'In progress',
    },
    running_summary: `${String(status.counts.live)} live members, ${String(status.counts.working)} working.`,
    threads: [],
    attention: [],
    workstreams: spec.slices.map((slice) => {
      const post = orchestrator.board.lastPostOf(slice.name)
      return {
        id: `ws-${slice.name}`,
        state: post !== null && /\[done\]/.test(post.text) ? 'done' : 'active',
        short: {
          title: slice.label ?? slice.name,
          line: post !== null ? `#${String(post.seq)} ${post.text.slice(0, 120)}` : 'waiting',
        },
        refs: [post !== null ? `#${String(post.seq)}` : `@${slice.name}`],
      }
    }),
    milestones: [],
    risks: [],
    now: {},
  })
  if (orchestrator.board.finished) {
    return { text: '', calls: [], done: true }
  }
  return {
    text: '',
    calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: false } }],
    done: false,
  }
}
