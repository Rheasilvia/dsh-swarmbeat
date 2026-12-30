import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshRequestFailureHandler, DshWorkspaceLifecycleHandlers } from '@host/adapter'
import type {
  Dsh03RequestErrorAction,
  Dsh03RequestErrorPayload,
  Dsh03SessionStopRequest,
} from './sdk.ts'

type RequestErrorSubscriber = (
  event: 'agent/request-error',
  listener: (
    payload: Dsh03RequestErrorPayload,
    next: () => Promise<Dsh03RequestErrorAction>,
  ) => Promise<Dsh03RequestErrorAction>,
) => () => void

type SessionStopSubscriber = (
  event: 'workspace/session-stop',
  listener: (request: Dsh03SessionStopRequest) => Promise<void> | void,
) => () => void

export function registerDsh03RequestFailureHook(
  agent: Agent,
  handler: DshRequestFailureHandler,
): () => void {
  const subscribe = agent.ctx.on.bind(agent.ctx) as RequestErrorSubscriber
  return subscribe('agent/request-error', async (payload, next) => {
    const outcome = await handler({
      turn: typeof payload.turn === 'number' ? payload.turn : undefined,
      failure: payload.failure,
    })
    if (outcome === 'handled') return undefined
    return next()
  })
}

export function registerDsh03WorkspaceLifecycleHooks(
  ctx: Context,
  handlers: DshWorkspaceLifecycleHandlers,
): () => void {
  return (ctx.on.bind(ctx) as SessionStopSubscriber)('workspace/session-stop', async (request) => {
    if (typeof request?.sessionId === 'string') {
      await handlers.onSessionsStopped([request.sessionId])
    }
  })
}
