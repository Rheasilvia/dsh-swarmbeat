import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { StreamChunk, UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subagent'
import { isQuotaError, type PreStepContext } from '@host/swarm'
import type { DshAdapterRuntime } from './runtime.ts'
import type { DshSessionRegistry } from './session-registry.ts'
import { makeBoardWakeMessage, makeHeadHookMessage } from './wake-notice.ts'

export interface DshAgentLifecycleOptions {
  readonly initialTurnViaSubagent?: boolean
  readonly awaitInitialTurnStart?: boolean
}

function isSubagentActivationMessage(message: UserMessage): boolean {
  return (
    message.source.kind === 'user' ||
    (message.source.kind === 'agent-message' && message.source.form === 'relay')
  )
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

  const unsubStatus = agent.ctx.on('agent/status', ({ status }) => {
    if (status === 'running') {
      awaitingInitialTurnStart = false
      committedVisibleText = false
      pendingAttemptVisibleText = false
      runtime.onTurnStart(memberName)
    }
  })

  const unsubSessionEvent = agent.ctx.on('session/event', (subject, event) => {
    if (subject !== agent.session) return
    if (event.type === 'turn/start') {
      awaitingInitialTurnStart = false
      quotaHandledTurn = null
      committedVisibleText = false
      pendingAttemptVisibleText = false
      runtime.onTurnStart(memberName)
      return
    }
    if (event.type === 'assistant/message') {
      if (awaitingInitialTurnStart) return
      const hasVisible = event.data.message.content.some(
        (block) => block.type === 'text' && /\S/u.test(block.text),
      )
      if (hasVisible) {
        committedVisibleText = true
        runtime.onAssistantText?.(memberName, true)
      }
      return
    }
    if (event.type === 'turn/end') {
      if (awaitingInitialTurnStart) {
        quotaHandledTurn = null
        pendingInitialActivation = false
        committedVisibleText = false
        pendingAttemptVisibleText = false
        return
      }
      const turn = event.data.turn
      const reason = event.data.reason
      pendingInitialActivation = false
      committedVisibleText = false
      pendingAttemptVisibleText = false
      if (reason.kind === 'error') {
        const alreadyHandled = quotaHandledTurn === turn
        quotaHandledTurn = null
        if (!alreadyHandled) {
          void runtime.onTurnError(memberName, reason.error).catch(() => undefined)
        }
        runtime.onTurnEnd?.(memberName)
        return
      }
      quotaHandledTurn = null
      if (reason.kind === 'aborted' || reason.kind === 'interrupted') {
        runtime.onTurnAborted(memberName)
      }
      runtime.onTurnEnd?.(memberName)
    }
  })

  const unsubStream = agent.ctx.on('agent/assistant-stream', ({ frame }) => {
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
      if (pendingAttemptVisibleText) {
        committedVisibleText = true
      }
    } else {
      pendingAttemptVisibleText = false
      runtime.onAssistantText?.(memberName, committedVisibleText)
    }
  })

  const unsubPreStep = agent.ctx.on(
    'agent/pre-step',
    async ({ step, messages, signal }, next): Promise<PreStepDecision> => {
      if (awaitingInitialTurnStart) return next()
      const decision = await next()
      if (decision.kind === 'reject' || signal.aborted) return decision
      const allowHeadHook = step === 1 && decision.messages.length > 0
      let preStepMessages: PreStepContext['messages'] = allowHeadHook ? messages : []
      if (allowHeadHook && pendingInitialActivation) {
        const activationIndex = messages.findIndex(isSubagentActivationMessage)
        if (activationIndex !== -1) {
          pendingInitialActivation = false
          preStepMessages = messages.map((msg, index) =>
            index === activationIndex
              ? { source: { kind: 'agy-swarm/board-wake', form: 'notice', reason: 'assignment' } }
              : msg,
          )
        }
      }
      const hookResult = runtime.onPreStep?.(memberName, {
        step,
        messages: preStepMessages,
      })
      if (hookResult === null || hookResult === undefined) {
        return decision
      }
      let nextMessages = decision.messages
      if (hookResult.headHookText !== undefined) {
        nextMessages = insertBeforeSnapshots(
          nextMessages,
          makeHeadHookMessage(hookResult.headHookText),
        )
      }
      if (hookResult.recoveryNoticeText !== undefined) {
        nextMessages = insertBeforeSnapshots(
          nextMessages,
          makeHeadHookMessage(hookResult.recoveryNoticeText),
        )
      }
      if (nextMessages === decision.messages) {
        return decision
      }
      return {
        ...decision,
        messages: nextMessages,
      }
    },
  )

  const unsubStop = agent.ctx.on('agent/turn-stopping', () => {
    if (awaitingInitialTurnStart) return undefined
    return runtime.onTurnStopping(memberName, (note, reason) => {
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
    })
  })

  const unsubErr = agent.ctx.on('agent/request-error', async (payload, next) => {
    if (awaitingInitialTurnStart) return next()
    if (isQuotaError(payload.failure)) {
      quotaHandledTurn = typeof payload.turn === 'number' ? payload.turn : null
      await runtime.onTurnError(memberName, payload.failure)
      return undefined
    }
    return next()
  })

  const disposers = [
    unsubStatus,
    unsubSessionEvent,
    unsubStream,
    unsubPreStep,
    unsubStop,
    unsubErr,
  ] as const
  if (memberName === 'coordinator') {
    registry.registerDisposer(...disposers)
  } else {
    registry.registerMemberDisposer(memberName, ...disposers)
  }
}
