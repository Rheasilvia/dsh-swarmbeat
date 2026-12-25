import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { clientInject, registerSwarmClientUi } from '@client/dsh/apply-client-plugin'

export const inject = clientInject

export function apply(ctx: ClientContext): void {
  registerSwarmClientUi(ctx)
}
