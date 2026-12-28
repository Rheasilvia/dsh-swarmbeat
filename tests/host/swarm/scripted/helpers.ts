import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMonitorMember, isNarratorMember, type SwarmMemberRecord } from '@shared'
import type { SwarmOrchestrator, SwarmTurnDelivery } from '@host/swarm'
import {
  doneMessage,
  type MutableConversationEntry,
  type PolicyDecision,
  type PolicyToolCall,
  type ScenarioSliceSpec,
  type ScenarioSpec,
} from './types.ts'

export function buildCoordinatorBootstrapCalls(spec: ScenarioSpec): readonly PolicyToolCall[] {
  const calls: PolicyToolCall[] = [{ name: 'swarm', args: { action: 'title', title: spec.title } }]
  for (const slice of spec.slices) {
    calls.push({
      name: 'swarm',
      args: {
        action: 'add',
        name: slice.name,
        brief: slice.brief,
        workspace: slice.workspace ?? 'inherit',
        ...(slice.workspace === 'share' ? { paths: ['.'] } : {}),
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
  return calls
}

export function decideCoordinatorBootstrap(spec: ScenarioSpec, step: number): PolicyDecision {
  if (step > 0) return { text: '', calls: [], done: true }
  return {
    text: `Starting swarm "${spec.title}" with ${String(spec.slices.length)} task workers.`,
    calls: buildCoordinatorBootstrapCalls(spec),
    done: true,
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

export function decideMonitorTurn(
  orchestrator: SwarmOrchestrator,
  member: SwarmMemberRecord,
  delivery: SwarmTurnDelivery,
  step: number,
  state: { monitorAlerted: boolean },
): PolicyDecision {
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
      calls: [{ name: 'read_board', args: { since: 0, limit: 100 } }],
      done: false,
    }
  }
  if (orchestrator.board.finished) {
    return { text: '', calls: [], done: true }
  }
  const status = orchestrator.board.status()
  const workers = status.members.filter(
    (m) => !m.killed && m.role === 'worker' && !isMonitorMember(m) && !isNarratorMember(m),
  )
  const stalled =
    workers.length > 0 && workers.every((m) => m.state === 'waiting' || m.state === 'stopped')
  if (stalled && !state.monitorAlerted) {
    state.monitorAlerted = true
    const waiting = workers.map((m) => m.name).join(', ')
    const latestSeq = orchestrator.board.posts().at(-1)?.seq
    const cite = latestSeq !== undefined ? ` #${String(latestSeq)}` : ''
    return {
      text: '',
      calls: [
        {
          name: 'post_message',
          args: {
            to: ['@coordinator'],
            text: `@coordinator [stall] everyone is waiting (${waiting}); no one is coming.${cite}`,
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

export function recordWorkArtifact(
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

export function findInheritedFacts(
  conversationsMap: ReadonlyMap<string, MutableConversationEntry>,
  memberName: string,
): { readonly header: string; readonly retry: string } | null {
  const conv = conversationsMap.get(memberName)
  if (conv === undefined) return null
  const text = conv.mutableMessages.map((m) => m.content).join('\n')
  const headerMatch = /header field is "([^"]+)"/i.exec(text)
  const retryMatch = /retry budget is (\d+)/i.exec(text)
  if (headerMatch?.[1] === undefined || retryMatch?.[1] === undefined) return null
  return { header: headerMatch[1], retry: retryMatch[1] }
}

export function decideStandardSliceWorkerTurn(
  orchestrator: SwarmOrchestrator,
  spec: ScenarioSpec,
  member: SwarmMemberRecord,
  delivery: SwarmTurnDelivery,
  step: number,
  checkpointed: Set<string>,
): PolicyDecision {
  const slice = spec.slices.find((s) => s.name === member.name)
  if (delivery.kind === 'assignment') {
    if (step === 0) {
      const artifact = recordWorkArtifact(orchestrator, member, slice)
      checkpointed.add(member.name)
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              to: [],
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
            to: ['@coordinator'],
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
    if (!checkpointed.has(member.name)) {
      checkpointed.add(member.name)
      const artifact = recordWorkArtifact(orchestrator, member, slice)
      return {
        text: '',
        calls: [
          {
            name: 'post_message',
            args: {
              to: [],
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
            to: ['@coordinator'],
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

export function decideVerifierTurn(
  orchestrator: SwarmOrchestrator,
  spec: ScenarioSpec,
  member: SwarmMemberRecord,
  step: number,
  state: { verifierResult: { readonly ok: boolean; readonly detail: string } | null },
): PolicyDecision {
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
      { name: 'post_message', args: { to: ['@coordinator'], text } },
      { name: 'swarm_wait', args: { since: member.last_read_seq, mentions_only: true } },
    ],
    done: false,
  }
}
