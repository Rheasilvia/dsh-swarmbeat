import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import {
  extractDshSessionReferenceIds,
  isAuxiliaryMember,
  isCoordinatorMember,
  parseTellCommandInput,
  SWARM_PRIMARY_COMMAND,
  SWARM_TELL_COMMAND,
  SWARM_USER_TELL_PREFIX,
} from '@shared'
import { makeWorkerCardMessage } from '@host/adapter'
import { buildWorkerMentionCardsContext, type Board } from '@host/board'
import type { SwarmEntry } from './mount.ts'

export interface TellWorkerResult {
  readonly seq: number
  readonly target: string
  readonly warnings: readonly string[]
}

export interface TellCommandDeps {
  readonly isEnabled: () => boolean
  readonly isRoot: (agent: Agent) => boolean
  readonly pending: ReadonlyMap<string, Promise<SwarmEntry | null>>
  readonly getEntryBySession: (sessionId: string) => SwarmEntry | undefined
  readonly getBoard: (swarmId: string) => Board | null
}

export interface WorkerCardHookDeps {
  readonly isEnabled: () => boolean
  readonly getBoard: (swarmId: string) => Board | null
}

function isContextReferenceMessage(message: UserMessage): boolean {
  const source = message.source as { readonly kind: string; readonly form?: unknown }
  if (source.kind === 'session-reference') return true
  return source.form === 'snapshot' || source.form === 'recall'
}

function insertBeforeContextReferences(
  admitted: readonly UserMessage[],
  inserted: UserMessage,
): UserMessage[] {
  const index = admitted.findIndex(isContextReferenceMessage)
  const at = index === -1 ? admitted.length : index
  return [...admitted.slice(0, at), inserted, ...admitted.slice(at)]
}

function extractDirectUserText(messages: readonly UserMessage[]): string {
  const chunks: string[] = []
  for (const message of messages) {
    if (message.source.kind !== 'user' || isContextReferenceMessage(message)) continue
    for (const block of message.content) {
      if (block.type === 'text' && block.text.length > 0) chunks.push(block.text)
    }
  }
  return chunks.join('\n')
}

function extractReferencedSessionIds(
  messages: readonly UserMessage[],
  rawText: string,
): ReadonlySet<string> {
  const ids = new Set<string>(extractDshSessionReferenceIds(rawText))
  for (const message of messages) {
    if (!isContextReferenceMessage(message)) continue
    const source = message.source as Record<string, unknown>
    const refs = source['references']
    if (Array.isArray(refs)) {
      for (const item of refs) {
        if (typeof item === 'object' && item !== null) {
          const id = (item as Record<string, unknown>)['sessionId']
          if (typeof id === 'string' && id.length > 0) ids.add(id)
        }
      }
    }
    for (const block of message.content) {
      if (block.type !== 'text') continue
      for (const hit of block.text.matchAll(/"sessionId"\s*:\s*"([^"]+)"/gu)) {
        const id = hit[1]
        if (id !== undefined && id.length > 0) ids.add(id)
      }
    }
  }
  return ids
}

export function attachRootWorkerCardPreStepHook(
  disposers: Map<Agent, () => void>,
  deps: WorkerCardHookDeps,
  rootAgent: Agent,
): void {
  if (disposers.has(rootAgent) || typeof rootAgent.ctx?.on !== 'function') return
  const dispose = rootAgent.ctx.on(
    'agent/pre-step',
    async ({ messages, signal }, next): Promise<PreStepDecision> => {
      const incomingText = extractDirectUserText(messages)
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted || !deps.isEnabled()) {
        return decision
      }
      if (decision.messages.some((msg) => msg.source.kind === 'agy-swarm/worker-card')) {
        return decision
      }
      const text = incomingText.length > 0 ? incomingText : extractDirectUserText(decision.messages)
      if (text.indexOf('@') === -1) return decision
      let board: Board | null
      try {
        board = deps.getBoard(rootAgent.id)
      } catch {
        return decision
      }
      if (board === null) return decision
      const excludeSessionIds = extractReferencedSessionIds(decision.messages, text)
      const built = buildWorkerMentionCardsContext(
        board,
        text,
        excludeSessionIds.size > 0 ? { excludeSessionIds } : {},
      )
      if (built === null) return decision
      return {
        ...decision,
        messages: insertBeforeContextReferences(
          decision.messages,
          makeWorkerCardMessage(built.text, built.members),
        ),
      }
    },
  )
  disposers.set(rootAgent, typeof dispose === 'function' ? dispose : () => undefined)
}

export async function executeTellForRootAgent(
  deps: TellCommandDeps,
  rootAgent: Agent,
  rawInput: string,
): Promise<TellWorkerResult> {
  if (!deps.isEnabled()) {
    throw new Error('SwarmBeat plugin is disabled in configuration')
  }
  if (!deps.isRoot(rootAgent)) {
    throw new Error(`/${SWARM_TELL_COMMAND} can only be run from a root session.`)
  }
  const parsed = parseTellCommandInput(rawInput)
  if (parsed === null) {
    throw new Error(`Usage: /${SWARM_TELL_COMMAND} <worker> <message>`)
  }
  const inFlight = deps.pending.get(rootAgent.id)
  if (inFlight !== undefined) {
    await inFlight.catch(() => null)
  }
  const entry = deps.getEntryBySession(rootAgent.id)
  if (entry === undefined) {
    let cold: Board | null = null
    try {
      cold = deps.getBoard(rootAgent.id)
    } catch {
      cold = null
    }
    if (cold !== null && cold.finished) {
      throw new Error(
        `Swarm is finished; reopen with /${SWARM_PRIMARY_COMMAND} before sending /${SWARM_TELL_COMMAND}.`,
      )
    }
    throw new Error(
      `No active SwarmBeat swarm in this session. Run /${SWARM_PRIMARY_COMMAND} first.`,
    )
  }
  const { orchestrator } = entry
  if (orchestrator.isClosed() || orchestrator.isFinishing() || orchestrator.board.finished) {
    throw new Error(
      `Swarm is finished; reopen with /${SWARM_PRIMARY_COMMAND} before sending /${SWARM_TELL_COMMAND}.`,
    )
  }
  const member = orchestrator.board.member(parsed.target)
  if (member === null) {
    throw new Error(`Unknown SwarmBeat member "@${parsed.target}".`)
  }
  if (isCoordinatorMember(member) || isAuxiliaryMember(member)) {
    throw new Error(
      `@${member.name} cannot be targeted with /${SWARM_TELL_COMMAND}; target a worker or verifier.`,
    )
  }
  if (member.killed) {
    throw new Error(`@${member.name} has been killed and cannot receive /${SWARM_TELL_COMMAND}.`)
  }
  if (member.retired === true) {
    throw new Error(`@${member.name} is retired and cannot receive /${SWARM_TELL_COMMAND}.`)
  }
  if (member.manual_pause != null) {
    throw new Error(
      `@${member.name} is manually paused; resume it before sending /${SWARM_TELL_COMMAND}.`,
    )
  }
  const appended = await orchestrator.board.append({
    agent: 'coordinator',
    to: [`@${member.name}`],
    kind: 'update',
    text: `${SWARM_USER_TELL_PREFIX}@${member.name} ${parsed.message}`,
    skipSelfRead: true,
  })
  return {
    seq: appended.seq,
    target: member.name,
    warnings: appended.warnings,
  }
}

export function createRootDirectBridge(deps: TellCommandDeps) {
  const disposers = new Map<Agent, () => void>()
  return {
    tellForAgent: (rootAgent: Agent, rawInput: string): Promise<TellWorkerResult> =>
      executeTellForRootAgent(deps, rootAgent, rawInput),
    hookRoot: (rootAgent: Agent): void =>
      attachRootWorkerCardPreStepHook(
        disposers,
        {
          isEnabled: deps.isEnabled,
          getBoard: deps.getBoard,
        },
        rootAgent,
      ),
    unhookRoot: (agent: Agent): void => {
      const dispose = disposers.get(agent)
      if (dispose === undefined) return
      disposers.delete(agent)
      try {
        dispose()
      } catch {
        return
      }
    },
    dispose: (): void => {
      for (const dispose of disposers.values()) {
        try {
          dispose()
        } catch {
          continue
        }
      }
      disposers.clear()
    },
  }
}
