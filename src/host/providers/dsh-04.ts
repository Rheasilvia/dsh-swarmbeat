import { Service, type Context, type Plugin } from '@deepseek-ai/cordis'
import type {
  DshProviderToolkit,
  DshRuntimeProvider,
  DshRuntimeProviderService,
} from '@host/adapter'
import { canActivateMemberViaSubagent } from './shared/setup.ts'
import { Dsh04BoundaryRegistry } from './v04/boundary.ts'
import { registerDsh04RequestFailureHook } from './v04/hooks.ts'
import { resumeDsh04MemberSession } from './v04/resume.ts'
import { createDsh04MemberSession } from './v04/spawn.ts'
import { bindDsh04MemberWorkspaces, resolveDsh04VerifierConfinement } from './v04/workspace.ts'

export function createDsh04RuntimeProviderWithToolkit(
  toolkit: DshProviderToolkit,
): DshRuntimeProvider {
  const boundaries = new Dsh04BoundaryRegistry()
  return {
    line: '0.4',
    canActivateViaSubagent: (ctx, spec, parentAgent) =>
      canActivateMemberViaSubagent(toolkit, ctx, spec, parentAgent),
    createMemberSession: async (input) => {
      await toolkit.isolation.authorizeWorkspaces(
        input.workspaceAuthority,
        input.spec.name,
        input.spec,
      )
      return createDsh04MemberSession(toolkit, boundaries, input)
    },
    resumeMemberSession: async (input) => {
      await toolkit.isolation.authorizeWorkspaces(
        input.workspaceAuthority,
        input.member.name,
        input.member,
      )
      return resumeDsh04MemberSession(toolkit, boundaries, input)
    },
    resolveVerifierConfinement: (ctx, session) =>
      resolveDsh04VerifierConfinement(toolkit, ctx, session),
    bindMemberWorkspaces: async (input) => {
      await toolkit.isolation.authorizeWorkspaces(input.workspaceAuthority, input.memberName, input)
      return bindDsh04MemberWorkspaces(toolkit, boundaries, input)
    },
    registerRequestFailureHook: registerDsh04RequestFailureHook,
    verifyPreStepBoundary: ({ ctx, agent }) => {
      const result = boundaries.verify(toolkit, ctx, agent.session)
      return result.ok ? { ok: true } : { ok: false, reason: result.reason }
    },
  }
}

export function createProviderPlugin(toolkit: DshProviderToolkit): Plugin<void> {
  return class Dsh04RuntimeProviderService extends Service implements DshRuntimeProviderService {
    readonly provider: DshRuntimeProvider

    constructor(ctx: Context) {
      super(ctx, toolkit.serviceName)
      this.provider = createDsh04RuntimeProviderWithToolkit(toolkit)
    }
  }
}
