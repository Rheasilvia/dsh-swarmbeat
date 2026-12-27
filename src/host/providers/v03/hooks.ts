import type { Agent } from '@deepseek-ai/dsh-agent'
import type { DshRequestFailureHandler } from '@host/adapter'

export function registerDsh03RequestFailureHook(
  agent: Agent,
  handler: DshRequestFailureHandler,
): () => void {
  return agent.ctx.on('agent/request-error', async (payload, next) => {
    const outcome = await handler({
      turn: typeof payload.turn === 'number' ? payload.turn : undefined,
      failure: payload.failure,
    })
    if (outcome === 'handled') return undefined
    return next()
  })
}
