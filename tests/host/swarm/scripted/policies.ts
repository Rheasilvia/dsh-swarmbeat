import { isMonitorMember, isNarratorMember, type SwarmMemberRecord } from '@shared'
import type { SwarmOrchestrator, SwarmTurnDelivery } from '@host/swarm'
import {
  decideCoordinatorBootstrap,
  decideMonitorTurn,
  decideNarratorTurn,
  decideStandardSliceWorkerTurn,
  decideVerifierTurn,
  findInheritedFacts,
} from './helpers.ts'
import {
  doneMessage,
  donePost,
  type MutableConversationEntry,
  type PolicyDecision,
  type ScenarioSpec,
} from './types.ts'

export interface ScriptedTurnContext {
  readonly orchestrator: SwarmOrchestrator
  readonly conversationsMap: ReadonlyMap<string, MutableConversationEntry>
  readonly member: SwarmMemberRecord
  readonly delivery: SwarmTurnDelivery
  readonly step: number
}

export interface ScriptedScenarioPolicy {
  shouldFailQuotaOnce(memberName: string): boolean
  decide(context: ScriptedTurnContext): PolicyDecision | null
}

function readBoardStep(
  member: SwarmMemberRecord,
  state: { coordinatorReadOnce: boolean },
): PolicyDecision {
  const since = state.coordinatorReadOnce ? member.last_read_seq : 0
  return {
    text: '',
    calls: [{ name: 'read_board', args: { since, limit: 200 } }],
    done: false,
  }
}

export function createDefaultScenarioPolicy(spec: ScenarioSpec): ScriptedScenarioPolicy {
  const checkpointed = new Set<string>()
  const state: {
    coordinatorReadOnce: boolean
    verifierResult: { readonly ok: boolean; readonly detail: string } | null
  } = {
    coordinatorReadOnce: false,
    verifierResult: null,
  }

  return {
    shouldFailQuotaOnce: () => false,
    decide({ orchestrator, member, delivery, step }) {
      if (isNarratorMember(member)) {
        return decideNarratorTurn(orchestrator, spec, member, step)
      }
      if (member.role === 'coordinator') {
        if (orchestrator.board.finished) return { text: '', calls: [], done: true }
        if (delivery.kind === 'user') return decideCoordinatorBootstrap(spec, step)
        if (step === 0) return readBoardStep(member, state)
        state.coordinatorReadOnce = true
        const allSlicesDone = spec.slices.every((slice) => doneMessage(orchestrator, slice.name))
        if (!allSlicesDone) return { text: '', calls: [], done: false }
        if (spec.verifier === true && orchestrator.board.member('verifier') === null) {
          return {
            text: '',
            calls: [
              {
                name: 'swarm',
                args: {
                  action: 'add',
                  name: 'verifier',
                  brief:
                    'Verify the completed slices end to end. Post @coordinator [done] verified.',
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
                to: [],
                text: `[done] ${spec.summary ?? 'Swarm complete.'}${verifiedSuffix} Completed slices: ${spec.slices.map((s) => s.name).join(', ')}.`,
              },
            },
          ],
          done: false,
        }
      }
      if (member.name === 'verifier') {
        return decideVerifierTurn(orchestrator, spec, member, step, state)
      }
      return decideStandardSliceWorkerTurn(orchestrator, spec, member, delivery, step, checkpointed)
    },
  }
}

export function createForkScenarioPolicy(spec: ScenarioSpec): ScriptedScenarioPolicy {
  const checkpointed = new Set<string>()
  const state = { coordinatorReadOnce: false, forkProbeAdded: false }

  return {
    shouldFailQuotaOnce: () => false,
    decide({ orchestrator, conversationsMap, member, delivery, step }) {
      if (isNarratorMember(member)) {
        return decideNarratorTurn(orchestrator, spec, member, step)
      }
      if (member.role === 'coordinator') {
        if (orchestrator.board.finished) return { text: '', calls: [], done: true }
        if (delivery.kind === 'user') return decideCoordinatorBootstrap(spec, step)
        if (step === 0) return readBoardStep(member, state)
        state.coordinatorReadOnce = true
        const source = spec.forkProbe?.source ?? spec.slices[0]?.name ?? 'seed'
        if (!state.forkProbeAdded && doneMessage(orchestrator, source)) {
          state.forkProbeAdded = true
          const openFact = spec.forkProbe?.openTurnFactText
          if (openFact !== undefined) {
            const sourceConv = conversationsMap.get(source)
            if (sourceConv !== undefined) {
              sourceConv.mutableMessages.push(
                { role: 'user', content: 'open turn 2 prompt' },
                { role: 'assistant', content: openFact },
              )
            }
          }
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
                  to: [],
                  text: `[done] Fork probe complete. Forked worker reported (#${String(forkedPost?.seq ?? '?')}); fresh worker lacked context (#${String(coldPost?.seq ?? '?')}).`,
                },
              },
            ],
            done: false,
          }
        }
        return { text: '', calls: [], done: false }
      }
      if (member.name === 'forkling' || member.name === 'cold') {
        const facts = findInheritedFacts(conversationsMap, member.name)
        const openFact = spec.forkProbe?.openTurnFactText
        const openFactSuffix =
          openFact !== undefined
            ? conversationsMap
                .get(member.name)
                ?.mutableMessages.some((m) => m.content.includes(openFact)) === true
              ? '; open-secret-present'
              : '; open-secret-absent'
            : ''
        const text =
          facts !== null
            ? `@coordinator [done] inherited context: header ${facts.header}; retry budget ${facts.retry}${openFactSuffix}.`
            : `@coordinator [done] I do not have the authentication header field or the retry budget in my context${openFactSuffix}.`
        return {
          text: '',
          calls: [
            { name: 'post_message', args: { to: ['@coordinator'], text } },
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      const slice = spec.slices.find((s) => s.name === member.name)
      if (delivery.kind === 'assignment' && slice?.seedFactText !== undefined) {
        const conv = conversationsMap.get(member.name)
        conv?.mutableMessages.push({ role: 'assistant', content: slice.seedFactText })
        return {
          text: slice.seedFactText,
          calls: [
            {
              name: 'post_message',
              args: {
                to: ['@coordinator'],
                text: '@coordinator [done] recorded auth spec in seed context.',
              },
            },
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      return decideStandardSliceWorkerTurn(orchestrator, spec, member, delivery, step, checkpointed)
    },
  }
}

export function createQuotaScenarioPolicy(spec: ScenarioSpec): ScriptedScenarioPolicy {
  const checkpointed = new Set<string>()
  const state = { coordinatorReadOnce: false, resumeHandled: false }
  let quotaFailedOnce = false

  return {
    shouldFailQuotaOnce(memberName: string) {
      if (quotaFailedOnce) return false
      const target =
        spec.quotaTarget ??
        spec.slices.find((s) => s.quotaFailOnce === true)?.name ??
        spec.slices[0]?.name
      if (target === undefined || memberName !== target) return false
      quotaFailedOnce = true
      return true
    },
    decide({ orchestrator, member, delivery, step }) {
      if (isNarratorMember(member)) {
        return decideNarratorTurn(orchestrator, spec, member, step)
      }
      if (member.role === 'coordinator') {
        if (orchestrator.board.finished) return { text: '', calls: [], done: true }
        if (delivery.kind === 'user') return decideCoordinatorBootstrap(spec, step)
        if (step === 0) return readBoardStep(member, state)
        state.coordinatorReadOnce = true
        const paused = orchestrator.board
          .status()
          .members.filter((m) => m.role === 'worker' && m.paused)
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
        const allSlicesDone = spec.slices.every((slice) => doneMessage(orchestrator, slice.name))
        if (!allSlicesDone) return { text: '', calls: [], done: false }
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                to: [],
                text: `[done] ${spec.summary ?? 'Swarm complete.'} Completed slices: ${spec.slices.map((s) => s.name).join(', ')}.`,
              },
            },
          ],
          done: false,
        }
      }
      return decideStandardSliceWorkerTurn(orchestrator, spec, member, delivery, step, checkpointed)
    },
  }
}

export function createStallScenarioPolicy(spec: ScenarioSpec): ScriptedScenarioPolicy {
  const state = { coordinatorReadOnce: false, monitorAlerted: false }

  return {
    shouldFailQuotaOnce: () => false,
    decide({ orchestrator, member, delivery, step }) {
      if (isNarratorMember(member)) {
        return decideNarratorTurn(orchestrator, spec, member, step)
      }
      if (isMonitorMember(member)) {
        return decideMonitorTurn(orchestrator, member, delivery, step, state)
      }
      if (member.role === 'coordinator') {
        if (orchestrator.board.finished) return { text: '', calls: [], done: true }
        if (delivery.kind === 'user') return decideCoordinatorBootstrap(spec, step)
        if (step === 0) return readBoardStep(member, state)
        state.coordinatorReadOnce = true
        const stuck = orchestrator.board.member('stuck')
        const nudged = orchestrator.board
          .posts()
          .some(
            (m) =>
              m.agent === 'coordinator' &&
              m.route?.selectors.includes('@stuck') &&
              m.text.includes('[nudge]'),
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
                  to: ['@stuck'],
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
                args: { to: [], text: '[done] Stall drill resolved by monitor and coordinator.' },
              },
            ],
            done: false,
          }
        }
        return { text: '', calls: [], done: false }
      }
      if (delivery.kind === 'assignment') {
        return {
          text: '',
          calls: [
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      if (step === 0) {
        return {
          text: '',
          calls: [{ name: 'read_board', args: { since: member.last_read_seq, limit: 50 } }],
          done: false,
        }
      }
      if (!doneMessage(orchestrator, member.name)) {
        return {
          text: '',
          calls: [
            {
              name: 'post_message',
              args: {
                to: ['@coordinator'],
                text: '@coordinator [done] resumed after monitor stall alert; work finished.',
              },
            },
            { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
          ],
          done: false,
        }
      }
      return {
        text: '',
        calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
        done: false,
      }
    },
  }
}

export function createScenarioPolicy(spec: ScenarioSpec): ScriptedScenarioPolicy {
  switch (spec.mode) {
    case 'default':
      return createDefaultScenarioPolicy(spec)
    case 'fork':
      return createForkScenarioPolicy(spec)
    case 'quota':
      return createQuotaScenarioPolicy(spec)
    case 'stall':
      return createStallScenarioPolicy(spec)
  }
}
