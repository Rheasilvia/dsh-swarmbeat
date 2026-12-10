import type { SwarmMemberRecord } from '#protocol'
import type { SwarmTurnDelivery } from './adapter.ts'
import type { SwarmOrchestrator } from './orchestrator.ts'
import {
  doneMessage,
  donePost,
  type PolicyDecision,
  type PolicyToolCall,
  type ScenarioSpec,
  type ScriptedSimulationState,
} from './scripted-types.ts'

export function decideCoordinatorTurn(
  orchestrator: SwarmOrchestrator,
  state: ScriptedSimulationState,
  spec: ScenarioSpec,
  member: SwarmMemberRecord,
  delivery: SwarmTurnDelivery,
  step: number,
): PolicyDecision {
  if (orchestrator.board.finished) return { text: '', calls: [], done: true }
  if (delivery.kind === 'user') {
    if (step > 0) return { text: '', calls: [], done: true }
    const calls: PolicyToolCall[] = [
      { name: 'swarm', args: { action: 'title', title: spec.title } },
    ]
    for (const slice of spec.slices) {
      calls.push({
        name: 'swarm',
        args: {
          action: 'add',
          name: slice.name,
          brief: slice.brief,
          workspace: slice.workspace ?? 'inherit',
          ...(slice.fork !== undefined ? { fork: slice.fork } : {}),
          ...(slice.model !== undefined ? { model: slice.model } : {}),
        },
      })
    }
    if (spec.narrator === true) {
      calls.push({
        name: 'swarm',
        args: {
          action: 'add',
          name: 'narrator',
          brief:
            'You are this swarm narrator. Never call post_message. Read the board and keep the Overview current.',
        },
      })
    }
    if (spec.monitor === true) {
      calls.push({
        name: 'swarm',
        args: {
          action: 'add',
          name: 'monitor',
          brief: 'You are this swarm stall monitor. Post only to break a stall.',
        },
      })
    }
    return {
      text: `Starting swarm "${spec.title}" with ${String(spec.slices.length)} task workers.`,
      calls,
      done: true,
    }
  }

  if (step === 0) {
    const since = state.coordinatorReadOnce ? member.last_read_seq : 0
    return {
      text: '',
      calls: [{ name: 'read_board', args: { since, limit: 200 } }],
      done: false,
    }
  }
  state.coordinatorReadOnce = true

  const status = orchestrator.board.status()
  const paused = status.members.filter((m) => m.role === 'worker' && m.paused)
  if (paused.length > 0 && !state.resumeHandled) {
    state.resumeHandled = true
    return {
      text: '',
      calls: paused.map((m) => ({
        name: 'swarm',
        args: { action: 'model', name: m.name, model: 'mock-backup' },
      })),
      done: false,
    }
  }

  if (spec.forkProbe !== undefined) {
    const source = spec.forkProbe.source
    if (!state.forkProbeAdded && doneMessage(orchestrator, source)) {
      state.forkProbeAdded = true
      return {
        text: '',
        calls: [
          {
            name: 'swarm',
            args: {
              action: 'add',
              name: 'forkling',
              fork: source,
              brief:
                'Using the context you inherited, report the authentication header field name and the retry budget. Post @coordinator [done] with both values.',
            },
          },
          {
            name: 'swarm',
            args: {
              action: 'add',
              name: 'cold',
              brief:
                'Report the authentication header field name and the retry budget. Post @coordinator [done] with both values, or say plainly that you do not have them.',
            },
          },
        ],
        done: false,
      }
    }
    if (doneMessage(orchestrator, 'forkling') && doneMessage(orchestrator, 'cold')) {
      const forkedPost = donePost(orchestrator, 'forkling')
      const coldPost = donePost(orchestrator, 'cold')
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: `[done] Fork probe complete. Forked worker reported (#${String(forkedPost?.seq ?? '?')}); fresh worker lacked context (#${String(coldPost?.seq ?? '?')}).`,
            },
          },
        ],
        done: false,
      }
    }
    return { text: '', calls: [], done: false }
  }

  if (spec.mode === 'stall') {
    const stuck = orchestrator.board.member('stuck')
    const nudged = orchestrator.board
      .posts()
      .some(
        (m) =>
          m.agent === 'coordinator' && /@stuck/.test(m.text) && /status|continue/i.test(m.text),
      )
    if (
      stuck !== null &&
      stuck.status === 'waiting' &&
      !doneMessage(orchestrator, 'stuck') &&
      !nudged
    ) {
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: '@stuck [nudge] please continue your assignment and post @coordinator [done].',
            },
          },
        ],
        done: false,
      }
    }
    if (doneMessage(orchestrator, 'stuck')) {
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: { text: '[done] Stall drill resolved by monitor and coordinator.' },
          },
        ],
        done: false,
      }
    }
    return { text: '', calls: [], done: false }
  }

  const allSlicesDone = spec.slices.every((slice) => doneMessage(orchestrator, slice.name))
  if (!allSlicesDone) {
    return { text: '', calls: [], done: false }
  }

  if (spec.verifier === true && orchestrator.board.member('verifier') === null) {
    return {
      text: '',
      calls: [
        {
          name: 'swarm',
          args: {
            action: 'add',
            name: 'verifier',
            brief: 'Verify the completed slices end to end. Post @coordinator [done] verified.',
          },
        },
      ],
      done: false,
    }
  }
  if (spec.verifier === true && !doneMessage(orchestrator, 'verifier')) {
    return { text: '', calls: [], done: false }
  }

  const verifiedSuffix =
    spec.verifier === true
      ? ` Verification posted at #${String(donePost(orchestrator, 'verifier')?.seq ?? '?')}.`
      : ''
  return {
    text: '',
    calls: [
      {
        name: 'post_message',
        args: {
          text: `[done] ${spec.summary ?? 'Swarm complete.'}${verifiedSuffix} Completed slices: ${spec.slices.map((s) => s.name).join(', ')}.`,
        },
      },
    ],
    done: false,
  }
}
