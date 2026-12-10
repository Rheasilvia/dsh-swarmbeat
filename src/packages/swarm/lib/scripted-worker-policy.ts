import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SwarmMemberRecord } from '#protocol'
import type { SwarmTurnDelivery } from './adapter.ts'
import type { SwarmOrchestrator } from './orchestrator.ts'
import {
  doneMessage,
  type PolicyDecision,
  type ScenarioSliceSpec,
  type ScenarioSpec,
  type ScriptedSimulationState,
} from './scripted-types.ts'

function recordWork(
  orchestrator: SwarmOrchestrator,
  member: SwarmMemberRecord,
  slice: ScenarioSliceSpec | undefined,
): string {
  mkdirSync(orchestrator.artifactDir, { recursive: true })
  const file = join(orchestrator.artifactDir, `${member.name}.txt`)
  writeFileSync(
    file,
    [
      `member: ${member.name}`,
      `slice: ${slice?.name ?? member.name}`,
      `label: ${slice?.label ?? member.name}`,
      `owned: ${slice?.files ?? 'as briefed'}`,
      `check: ${slice?.check ?? 'pass'}`,
    ].join('\n') + '\n',
    'utf8',
  )
  return file
}

function findInheritedFacts(
  state: ScriptedSimulationState,
  memberName: string,
): { readonly header: string; readonly retry: string } | null {
  const conv = state.conversationsMap.get(memberName)
  if (conv === undefined) return null
  const text = conv.mutableMessages.map((m) => m.content).join('\n')
  const headerMatch = /header field is "([^"]+)"/i.exec(text)
  const retryMatch = /retry budget is (\d+)/i.exec(text)
  if (headerMatch?.[1] === undefined || retryMatch?.[1] === undefined) return null
  return { header: headerMatch[1], retry: retryMatch[1] }
}

export function decideWorkerTurn(
  orchestrator: SwarmOrchestrator,
  state: ScriptedSimulationState,
  spec: ScenarioSpec,
  member: SwarmMemberRecord,
  delivery: SwarmTurnDelivery,
  step: number,
): PolicyDecision {
  if (spec.mode === 'stall' && member.name === 'stuck') {
    if (delivery.kind === 'assignment') {
      return {
        text: '',
        calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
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
  }

  if (member.name === 'verifier') {
    if (step === 0) {
      return {
        text: '',
        calls: [{ name: 'read_board', args: { since: 0, limit: 200 } }],
        done: false,
      }
    }
    if (state.verifierResult !== null) {
      return {
        text: '',
        calls: [{ name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } }],
        done: false,
      }
    }
    const missing = spec.slices
      .map((slice) => join(orchestrator.artifactDir, `${slice.name}.txt`))
      .filter((file) => !existsSync(file))
    state.verifierResult =
      missing.length === 0
        ? { ok: true, detail: `checked ${String(spec.slices.length)} slice artifacts.` }
        : { ok: false, detail: `missing ${missing.join(', ')}` }
    const text = state.verifierResult.ok
      ? `@coordinator [done] verified all ${String(spec.slices.length)} slices. ${state.verifierResult.detail}`
      : `@coordinator [checkpoint] defects found: ${state.verifierResult.detail}`
    return {
      text: '',
      calls: [
        { name: 'post_message', args: { text } },
        { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
      ],
      done: false,
    }
  }

  if (spec.forkProbe !== undefined && (member.name === 'forkling' || member.name === 'cold')) {
    const facts = findInheritedFacts(state, member.name)
    const text =
      facts !== null
        ? `@coordinator [done] inherited context: header ${facts.header}; retry budget ${facts.retry}.`
        : '@coordinator [done] I do not have the authentication header field or the retry budget in my context.'
    return {
      text: '',
      calls: [
        { name: 'post_message', args: { text } },
        { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
      ],
      done: false,
    }
  }

  const slice = spec.slices.find((s) => s.name === member.name)
  if (delivery.kind === 'assignment') {
    if (slice?.seedFactText !== undefined) {
      const conv = state.conversationsMap.get(member.name)
      conv?.mutableMessages.push({ role: 'assistant', content: slice.seedFactText })
      return {
        text: slice.seedFactText,
        calls: [
          {
            name: 'post_message',
            args: { text: '@coordinator [done] recorded auth spec in seed context.' },
          },
          { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
        ],
        done: false,
      }
    }
    if (step === 0) {
      const artifact = recordWork(orchestrator, member, slice)
      const memberSimState = state.simState.get(member.name) ?? {}
      memberSimState.checkpointed = true
      state.simState.set(member.name, memberSimState)
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: `[checkpoint] @${member.name} landed ${slice?.label ?? member.name}; artifact ${artifact}.`,
            },
          },
        ],
        done: false,
      }
    }
    const artifact = join(orchestrator.artifactDir, `${member.name}.txt`)
    return {
      text: '',
      calls: [
        {
          name: 'post_message',
          args: {
            text: `@coordinator [done] ${slice?.label ?? member.name} complete. Artifact: ${artifact}. Check: ${slice?.check ?? 'pass'}.`,
          },
        },
        { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
      ],
      done: false,
    }
  }

  if (step === 0) {
    return {
      text: '',
      calls: [{ name: 'read_board', args: { since: 0, limit: 50 } }],
      done: false,
    }
  }

  if (slice !== undefined && !doneMessage(orchestrator, member.name)) {
    const memberSimState = state.simState.get(member.name) ?? {}
    if (memberSimState.checkpointed !== true) {
      memberSimState.checkpointed = true
      state.simState.set(member.name, memberSimState)
      const artifact = recordWork(orchestrator, member, slice)
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              text: `[checkpoint] @${member.name} resumed after interruption; artifact ${artifact}.`,
            },
          },
        ],
        done: false,
      }
    }
    const artifact = join(orchestrator.artifactDir, `${member.name}.txt`)
    return {
      text: '',
      calls: [
        {
          name: 'post_message',
          args: {
            text: `@coordinator [done] ${slice.label ?? member.name} complete after resuming. Artifact: ${artifact}.`,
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
}
