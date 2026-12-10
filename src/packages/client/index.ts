import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { clientInject, registerSwarmClientUi } from './lib/dsh/mount.ts'

export const inject = clientInject

export function apply(ctx: ClientContext): void {
  registerSwarmClientUi(ctx)
}
