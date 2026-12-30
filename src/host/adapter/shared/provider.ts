import { Service, type Context, type Plugin } from '@deepseek-ai/cordis'
import type {
  DshProviderToolkit,
  DshRuntimeProvider,
  DshRuntimeProviderService,
} from '@host/adapter'
import { registerWorkspaceHooks } from './hooks.ts'
import { canActivateMemberViaSubagent } from './setup.ts'

type Operations = Omit<DshRuntimeProvider, 'canActivateViaSubagent'>

export function defineProvider(operations: (toolkit: DshProviderToolkit) => Operations) {
  function createProvider(toolkit: DshProviderToolkit): DshRuntimeProvider {
    const adapter = operations(toolkit)
    const { authorizeWorkspaces } = toolkit.isolation
    const extraHooks = adapter.registerWorkspaceLifecycleHooks
    return {
      ...adapter,
      canActivateViaSubagent: (ctx, spec, parent) =>
        canActivateMemberViaSubagent(toolkit, ctx, spec, parent),
      registerWorkspaceLifecycleHooks: (ctx, handlers) =>
        registerWorkspaceHooks(toolkit, ctx, handlers, extraHooks?.(ctx, handlers)),
      async createMemberSession(input) {
        await authorizeWorkspaces(input.workspaceAuthority, input.spec.name, input.spec)
        return adapter.createMemberSession(input)
      },
      async resumeMemberSession(input) {
        await authorizeWorkspaces(input.workspaceAuthority, input.member.name, input.member)
        return adapter.resumeMemberSession(input)
      },
      async bindMemberWorkspaces(input) {
        await authorizeWorkspaces(input.workspaceAuthority, input.memberName, input)
        return adapter.bindMemberWorkspaces(input)
      },
    }
  }

  function createProviderPlugin(toolkit: DshProviderToolkit): Plugin<void> {
    return class RuntimeProviderService extends Service implements DshRuntimeProviderService {
      readonly provider: DshRuntimeProvider

      constructor(ctx: Context) {
        super(ctx, toolkit.serviceName)
        this.provider = createProvider(toolkit)
      }
    }
  }

  return { createProvider, createProviderPlugin }
}
