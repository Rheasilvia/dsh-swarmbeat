import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshRequestFailureHandler } from '@host/adapter'
import type { Dsh04RequestFinishAction, Dsh04RequestFinishPayload } from './sdk.ts'

type RequestFinishSubscriber = (
  event: 'agent/request-finish',
  listener: (
    payload: Dsh04RequestFinishPayload,
    next: () => Promise<Dsh04RequestFinishAction>,
  ) => Promise<Dsh04RequestFinishAction>,
) => () => void

export function registerDsh04RequestFailureHook(
  agent: Agent,
  handler: DshRequestFailureHandler,
): () => void {
  const subscribe = agent.ctx.on.bind(agent.ctx) as unknown as RequestFinishSubscriber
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
