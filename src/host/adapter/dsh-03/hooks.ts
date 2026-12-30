import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  DshRequestFailureHandler,
  DshWorkspaceActivityItem,
  DshWorkspaceLifecycleHandlers,
} from '@host/adapter'
import type {
  Dsh03RequestErrorAction,
  Dsh03RequestErrorPayload,
  Dsh03SessionActivity,
  Dsh03SessionActivityRequest,
  Dsh03SessionStopRequest,
} from './sdk.ts'

type RequestErrorSubscriber = (
  event: 'agent/request-error',
  listener: (
    payload: Dsh03RequestErrorPayload,
    next: () => Promise<Dsh03RequestErrorAction>,
  ) => Promise<Dsh03RequestErrorAction>,
) => () => void

type SessionActivitySubscriber = (
  event: 'workspace/session-activity',
  listener: <T extends Dsh03SessionActivity>(
    request: Dsh03SessionActivityRequest,
    next: () => Promise<readonly T[]>,
  ) => Promise<readonly (T | DshWorkspaceActivityItem)[]>,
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
  const disposers = [
    (ctx.on.bind(ctx) as SessionActivitySubscriber)(
      'workspace/session-activity',
      async (request, next) => {
        const own =
          typeof request?.sessionId === 'string' ? handlers.reportActivity(request.sessionId) : []
        const rest = await next()
        return own.length > 0 ? [...own, ...rest] : rest
      },
    ),
    (ctx.on.bind(ctx) as SessionStopSubscriber)('workspace/session-stop', async (request) => {
      if (typeof request?.sessionId === 'string') {
        await handlers.onSessionsStopped([request.sessionId])
      }
    }),
  ]
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
