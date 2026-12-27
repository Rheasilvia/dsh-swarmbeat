import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type { DshMemberSeedInput, DshProviderToolkit } from '@host/adapter'
import type { DelegatedBoundary } from './permissions.ts'

export function clearForkedChildInbox(toolkit: DshProviderToolkit, child: Agent): void {
  const inbox = child.inbox as { readonly clear?: () => void } | undefined
  if (typeof inbox?.clear !== 'function') {
    throw toolkit.createForkBoundaryError('forked child inbox cannot be cleared during setup')
  }
  try {
    inbox.clear()
  } catch (error) {
    throw toolkit.createForkBoundaryError(
      `failed to clear forked child inbox during setup: ${toolkit.errorMessage(error)}`,
      error,
    )
  }
}

export async function createConfiguredSeededChild<
  T extends { readonly agent: Agent; dispose(): Promise<void> },
>(
  toolkit: DshProviderToolkit,
  input: {
    readonly boundary: DelegatedBoundary
    readonly seed: DshMemberSeedInput | null
    readonly selection: ModelSelection
    readonly afterSetup?: (childCtx: Context, child: Agent) => Promise<void> | void
    readonly createChild: (setup: (childCtx: Context, child: Agent) => Promise<void>) => Promise<T>
  },
): Promise<T> {
  if (input.seed !== null) {
    toolkit.assertValidMemberSeed(input.seed)
  }
  let cleared = false
  const handle = await input.boundary.createAndVerifyChild(
    input.seed?.events ?? [],
    (applyBoundary) =>
      input.createChild(async (childCtx, child) => {
        if (input.seed !== null) {
          clearForkedChildInbox(toolkit, child)
          cleared = true
        }
        applyBoundary(childCtx, child)
        toolkit.applyDshModelSelection(child, input.selection)
        await input.afterSetup?.(childCtx, child)
      }),
  )
  if (input.seed !== null && !cleared) {
    try {
      clearForkedChildInbox(toolkit, handle.agent)
    } catch (error) {
      await handle.dispose().catch(() => undefined)
      throw error
    }
  }
  return handle
}
