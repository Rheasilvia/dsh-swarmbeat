import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {
  DshRequestFailureHandler,
  DshWorkspaceActivityItem,
  DshWorkspaceLifecycleHandlers,
} from '@host/adapter'
import type {
  Dsh04RequestFinishAction,
  Dsh04RequestFinishPayload,
  Dsh04SessionActivity,
  Dsh04SessionActivityRequest,
  Dsh04SessionDeletionRequest,
  Dsh04SessionStopRequest,
} from './sdk.ts'

type RequestFinishSubscriber = (
  event: 'agent/request-finish',
  listener: (
    payload: Dsh04RequestFinishPayload,
    next: () => Promise<Dsh04RequestFinishAction>,
  ) => Promise<Dsh04RequestFinishAction>,
) => () => void

type SessionActivitySubscriber = (
  event: 'workspace/session-activity',
  listener: <T extends Dsh04SessionActivity>(
    request: Dsh04SessionActivityRequest,
    next: () => Promise<readonly T[]>,
  ) => Promise<readonly (T | DshWorkspaceActivityItem)[]>,
) => () => void

type SessionStopSubscriber = (
  event: 'workspace/session-stop',
  listener: (request: Dsh04SessionStopRequest) => Promise<void> | void,
) => () => void

type SessionDeletedSubscriber = (
  event: 'workspace/session-deleted',
  listener: (request: Dsh04SessionDeletionRequest) => Promise<void> | void,
) => () => void

export function registerDsh04RequestFailureHook(
  agent: Agent,
  handler: DshRequestFailureHandler,
): () => void {
  const subscribe = agent.ctx.on.bind(agent.ctx) as RequestFinishSubscriber
  return subscribe('agent/request-finish', async (payload, next) => {
    const reason = payload.reason
    if (
      reason !== undefined &&
      (reason.kind === 'error' || reason.kind === 'aborted') &&
      reason.failure !== undefined
    ) {
      const outcome = await handler({
        turn: typeof payload.turn === 'number' ? payload.turn : undefined,
        failure: reason.failure,
      })
      if (outcome === 'handled') return undefined
    }
    return next()
  })
}

export function registerDsh04WorkspaceLifecycleHooks(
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
      if (Array.isArray(request?.sessionIds)) {
        await handlers.onSessionsStopped(request.sessionIds)
      }
    }),
    (ctx.on.bind(ctx) as SessionDeletedSubscriber)('workspace/session-deleted', async (request) => {
      if (Array.isArray(request?.sessionIds)) {
        const ids = request.sessionIds.filter((id): id is string => typeof id === 'string')
        if (ids.length > 0) await handlers.onSessionsDeleted?.(ids)
      }
    }),
  ]
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
