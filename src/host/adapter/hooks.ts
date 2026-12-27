import type { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { StreamChunk, UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subagent'
import { getRoleCapabilities } from '@shared'
import { isQuotaError, type PreStepContext } from '@host/swarm'
import type { DshRuntimeProvider } from './provider.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import type { DshSessionRegistry } from './sessions.ts'
import { recordTurnBoundary, restoreTurnBoundary } from './members/control.ts'
import { makeBoardWakeMessage, makeHeadHookMessage } from './wake.ts'

export interface DshAgentLifecycleOptions {
  readonly initialTurnViaSubagent?: boolean
  readonly awaitInitialTurnStart?: boolean
}

function isSubagentActivationMessage(message: UserMessage): boolean {
  return message.source.kind === 'agent-message' && message.source.form === 'relay'
}

function isVisibleAssistantChunk(chunk: StreamChunk): boolean {
  if (chunk.type === 'text-delta') {
    return /\S/u.test(chunk.text)
  }
  if (chunk.type === 'block-end' && chunk.block.type === 'text') {
    return /\S/u.test(chunk.block.text)
  }
  return false
}

function isSnapshotMessage(message: UserMessage): boolean {
  return 'form' in message.source && message.source.form === 'snapshot'
}

function insertBeforeSnapshots(
  admitted: readonly UserMessage[],
  inserted: UserMessage,
): UserMessage[] {
  const snapshotIndex = admitted.findIndex(isSnapshotMessage)
  const at = snapshotIndex === -1 ? admitted.length : snapshotIndex
  return [...admitted.slice(0, at), inserted, ...admitted.slice(at)]
}

export function wireDshAgentLifecycle(
  ctx: Context,
  provider: DshRuntimeProvider,
  registry: DshSessionRegistry,
  runtime: DshAdapterRuntime,
  agent: Agent,
  memberName: string,
  options: DshAgentLifecycleOptions = {},
): void {
  let quotaHandledTurn: number | null = null
  let committedVisibleText = false
  let pendingAttemptVisibleText = false
  let pendingInitialActivation = options.initialTurnViaSubagent === true
  let awaitingInitialTurnStart = options.awaitInitialTurnStart === true
  let warnedSeq: number | undefined
  let pendingRead: { id: UserMessage['id']; text: string; confirm: () => void } | undefined

  if (memberName !== 'coordinator' && !pendingInitialActivation) void restoreTurnBoundary(agent)

  const resetText = (): void => {
    committedVisibleText = false
    pendingAttemptVisibleText = false
  }
  const disposers: Array<() => void> = [
    agent.ctx.on('agent/status', ({ status }) => {
      if (status === 'running') {
        awaitingInitialTurnStart = false
        resetText()
        runtime.onTurnStart(memberName)
      } else {
        runtime.onHandoff?.(memberName, 'idle')
      }
    }),
    agent.ctx.on('agent/inbox/claimed', ({ message, turn }) => {
      if (message.source.kind === 'agy-swarm/board-wake' && message.source.deliveryId) {
        runtime.onHandoff?.(memberName, 'claimed', message.source.deliveryId, turn)
      }
    }),
    agent.ctx.on('agent/inbox/discarded', ({ message }) => {
      if (message.source.kind === 'agy-swarm/board-wake' && message.source.deliveryId) {
        runtime.onHandoff?.(
          memberName,
          'discarded',
          message.source.deliveryId,
          agent.status === 'idle',
        )
      }
    }),
    agent.ctx.on('session/event', (subject, event) => {
      if (subject !== agent.session) return
      if (event.type === 'turn/start' || event.type === 'turn/end') {
        recordTurnBoundary(agent, event)
        warnedSeq = undefined
        pendingRead = undefined
      }
      if (event.type === 'turn/start') {
        awaitingInitialTurnStart = false
        quotaHandledTurn = null
        resetText()
        runtime.onTurnStart(memberName)
        return
      }
      if (event.type === 'user/message' && !awaitingInitialTurnStart) {
        const source = event.data.source
        if (memberName === 'coordinator' && source.kind === 'user')
          runtime.onUserInput?.(
            event.data.id,
            event.data.content
              .flatMap((block) => (block.type === 'text' ? [block.text] : []))
              .join('\n'),
          )
        if (source.kind === 'agy-swarm/board-wake' && source.seqs?.length) {
          if (source.reason === 'park_guard_read') {
            const first = event.data.content[0]
            if (
              pendingRead &&
              event.data.id === pendingRead.id &&
              event.data.content.length === 1 &&
              first?.type === 'text' &&
              first.text === pendingRead.text
            ) {
              pendingRead.confirm()
              pendingRead = undefined
            }
          } else
            runtime.onMentionsAdmitted?.(
              memberName,
              source.seqs,
              source.reason === 'working_mentions',
              source.deliveryId,
            )
        }
        return
      }
      if (event.type === 'assistant/message') {
        if (
          !awaitingInitialTurnStart &&
          event.data.message.content.some(
            (block) => block.type === 'text' && /\S/u.test(block.text),
          )
        ) {
          committedVisibleText = true
          runtime.onAssistantText?.(memberName, true)
        }
        return
      }
      if (event.type === 'turn/end') {
        const turn = event.data.turn
        const reason = event.data.reason
        pendingInitialActivation = false
        resetText()
        if (awaitingInitialTurnStart) {
          quotaHandledTurn = null
          return
        }
        runtime.recordLastTurnEnd(memberName, Number(event.seq))
        const alreadyHandled = quotaHandledTurn === turn
        quotaHandledTurn = null
        if (reason.kind === 'error') {
          if (!alreadyHandled)
            void runtime.onTurnError(memberName, reason.error).catch(() => undefined)
          runtime.onTurnEnd?.(memberName, turn, false)
          return
        }
        const aborted = reason.kind === 'aborted' || reason.kind === 'interrupted'
        if (aborted && !alreadyHandled) runtime.onTurnAborted(memberName)
        runtime.onTurnEnd?.(memberName, turn, aborted)
      }
    }),
    agent.ctx.on('agent/assistant-stream', ({ frame }) => {
      if (awaitingInitialTurnStart) return
      if (frame.type === 'start') {
        pendingAttemptVisibleText = false
        return
      }
      if (frame.type === 'chunk') {
        if (isVisibleAssistantChunk(frame.chunk)) {
          pendingAttemptVisibleText = true
          runtime.onAssistantText?.(memberName, true)
        }
        return
      }
      if (frame.outcome.kind === 'committed') {
        if (pendingAttemptVisibleText) committedVisibleText = true
      } else {
        pendingAttemptVisibleText = false
        runtime.onAssistantText?.(memberName, committedVisibleText)
      }
    }),
    agent.ctx.on(
      'agent/pre-step',
      async ({ step, messages, signal }, next): Promise<PreStepDecision> => {
        if (awaitingInitialTurnStart) return next()
        const decision = await next()
        if (decision.kind === 'reject' || signal.aborted) return decision
        if (provider.verifyPreStepBoundary !== undefined) {
          const check = await provider.verifyPreStepBoundary({
            ctx,
            agent,
            memberName,
            step,
            signal,
          })
          if (!check.ok) {
            if (typeof ctx.logger?.warn === 'function') {
              ctx.logger.warn(`SwarmBeat boundary guard blocked @${memberName}: ${check.reason}`)
            }
            const member = runtime.resolveMember(memberName)
            const blockedAfterFinish =
              runtime.isFinished?.() === true &&
              (member === null || !getRoleCapabilities(member).wakeableAfterFinish)
            if (!blockedAfterFinish) {
              void runtime.onTurnError(memberName, new Error(check.reason)).catch(() => undefined)
            }
            return { kind: 'reject', reason: check.reason } as PreStepDecision
          }
        }
        if (runtime.resolveMember(memberName)?.manual_pause) return { kind: 'reject' }
        const allowHeadHook = step === 1 && decision.messages.length > 0
        let preStepMessages: PreStepContext['messages'] = allowHeadHook ? messages : []
        if (allowHeadHook && pendingInitialActivation) {
          const idx = messages.findIndex(isSubagentActivationMessage)
          if (idx !== -1) {
            pendingInitialActivation = false
            preStepMessages = messages.map((msg, i) =>
              i === idx
                ? { source: { kind: 'agy-swarm/board-wake', form: 'notice', reason: 'assignment' } }
                : msg,
            )
          }
        }
        const hook = runtime.onPreStep?.(memberName, { step, messages: preStepMessages })
        if (!hook) return decision
        let nextMessages = decision.messages
        if (hook.headHookText !== undefined)
          nextMessages = insertBeforeSnapshots(nextMessages, makeHeadHookMessage(hook.headHookText))
        if (hook.recoveryNoticeText !== undefined)
          nextMessages = insertBeforeSnapshots(
            nextMessages,
            makeHeadHookMessage(hook.recoveryNoticeText),
          )
        if (hook.mentions)
          nextMessages = insertBeforeSnapshots(
            nextMessages,
            makeBoardWakeMessage(hook.mentions.text, {
              seqs: hook.mentions.seqs,
              reason: 'working_mentions',
            }),
          )
        return nextMessages === decision.messages
          ? decision
          : { ...decision, messages: nextMessages }
      },
    ),
    agent.ctx.on('agent/turn-stopping', ({ signal }) => {
      if (awaitingInitialTurnStart || signal.aborted) return undefined
      return runtime.onTurnStopping(memberName, (note, reason, read) => {
        if (read && warnedSeq === read.seq) {
          const message = makeBoardWakeMessage(read.text, {
            reason: 'park_guard_read',
            seqs: [read.seq],
          })
          pendingRead = { id: message.id, text: read.text, confirm: read.confirm }
          try {
            agent.steer(message)
          } catch (error) {
            pendingRead = undefined
            throw error
          }
          return
        }
        const wakeReason = reason ?? 'park_guard'
        agent.steer(
          makeBoardWakeMessage(note, {
            summary:
              wakeReason === 'unaddressed_post'
                ? 'Unaddressed board post may require @mention before waiting'
                : 'Unread board mention requires read_board before waiting',
            reason: wakeReason,
          }),
        )
        warnedSeq = read?.seq
      })
    }),
    provider.registerRequestFailureHook(agent, async ({ turn, failure }) => {
      if (awaitingInitialTurnStart) return 'delegate'
      if (isQuotaError(failure)) {
        const member = runtime.resolveMember(memberName)
        if (
          runtime.isFinished?.() === true &&
          (member === null || !getRoleCapabilities(member).wakeableAfterFinish)
        ) {
          return 'delegate'
        }
        if (turn !== undefined && quotaHandledTurn === turn) {
          return 'handled'
        }
        quotaHandledTurn = turn ?? null
        await runtime.onTurnError(memberName, failure)
        return 'handled'
      }
      return 'delegate'
    }),
  ]
  if (memberName === 'coordinator') registry.registerDisposer(...disposers)
  else registry.registerMemberDisposer(memberName, ...disposers)
}
