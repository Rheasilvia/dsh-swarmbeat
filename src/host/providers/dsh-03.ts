import { Service, type Context, type Plugin } from '@deepseek-ai/cordis'
import type {
  DshProviderToolkit,
  DshRuntimeProvider,
  DshRuntimeProviderService,
} from '@host/adapter'
import { registerDsh03RequestFailureHook } from './v03/hooks.ts'
import { resumeDsh03MemberSession } from './v03/resume.ts'
import { canActivateDsh03ViaSubagent, createDsh03MemberSession } from './v03/spawn.ts'
import { bindDsh03MemberWorkspaces, resolveDsh03VerifierConfinement } from './v03/workspace.ts'

export function createDsh03RuntimeProviderWithToolkit(
  toolkit: DshProviderToolkit,
): DshRuntimeProvider {
  return {
    line: '0.3',
    canActivateViaSubagent: (ctx, spec, parentAgent) =>
      canActivateDsh03ViaSubagent(toolkit, ctx, spec, parentAgent),
    createMemberSession: (input) => createDsh03MemberSession(toolkit, input),
    resumeMemberSession: (input) => resumeDsh03MemberSession(toolkit, input),
    resolveVerifierConfinement: (ctx, session) =>
      resolveDsh03VerifierConfinement(toolkit, ctx, session),
    bindMemberWorkspaces: (input) => bindDsh03MemberWorkspaces(toolkit, input),
    registerRequestFailureHook: registerDsh03RequestFailureHook,
  }
}

export function createProviderPlugin(toolkit: DshProviderToolkit): Plugin<void> {
  return class Dsh03RuntimeProviderService extends Service implements DshRuntimeProviderService {
    readonly provider: DshRuntimeProvider

    constructor(ctx: Context) {
      super(ctx, toolkit.serviceName)
      this.provider = createDsh03RuntimeProviderWithToolkit(toolkit)
    }
  }
}
