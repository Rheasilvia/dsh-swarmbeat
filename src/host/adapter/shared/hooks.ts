import type { Context } from '@deepseek-ai/cordis'
import type {
  DshProviderToolkit,
  DshWorkspaceActivityItem,
  DshWorkspaceLifecycleHandlers,
} from '@host/adapter'

type SessionActivitySubscriber = (
  event: 'workspace/session-activity',
  listener: <T>(
    request: { readonly sessionId: string },
    next: () => Promise<readonly T[]>,
  ) => Promise<readonly (T | DshWorkspaceActivityItem)[]>,
) => () => void

export function registerWorkspaceHooks(
  toolkit: Pick<DshProviderToolkit, 'drainDisposers'>,
  ctx: Context,
  handlers: Pick<DshWorkspaceLifecycleHandlers, 'reportActivity'>,
  extra?: () => void,
): () => void {
  const disposers = [
    (ctx.on.bind(ctx) as SessionActivitySubscriber)(
      'workspace/session-activity',
      async (req, next) => {
        const own = typeof req?.sessionId === 'string' ? handlers.reportActivity(req.sessionId) : []
        const rest = await next()
        return own.length ? [...own, ...rest] : rest
      },
    ),
    ...(extra ? [extra] : []),
  ]
  return () => toolkit.drainDisposers(disposers)
}
