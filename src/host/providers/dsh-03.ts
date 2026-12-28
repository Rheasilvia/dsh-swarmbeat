import { Service, type Context, type Plugin } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {
  DshProviderToolkit,
  DshRuntimeProvider,
  DshRuntimeProviderService,
  PinnedWorkspace,
} from '@host/adapter'
import { canActivateMemberViaSubagent, resolveSharedVerifierConfinement } from './shared/setup.ts'
import { registerDsh03RequestFailureHook } from './v03/hooks.ts'
import { resumeDsh03MemberSession } from './v03/resume.ts'
import { createDsh03MemberSession } from './v03/spawn.ts'
import { bindDsh03MemberWorkspaces } from './v03/workspace.ts'

export function createDsh03RuntimeProviderWithToolkit(
  toolkit: DshProviderToolkit,
): DshRuntimeProvider {
  const assignments = new WeakMap<Session, readonly PinnedWorkspace[]>()
  return {
    line: '0.3',
    canActivateViaSubagent: (ctx, spec, parentAgent) =>
      canActivateMemberViaSubagent(toolkit, ctx, spec, parentAgent),
    createMemberSession: async (input) => {
      await toolkit.isolation.authorizeWorkspaces(
        input.workspaceAuthority,
        input.spec.name,
        input.spec,
      )
      return createDsh03MemberSession(toolkit, input)
    },
    resumeMemberSession: async (input) => {
      await toolkit.isolation.authorizeWorkspaces(
        input.workspaceAuthority,
        input.member.name,
        input.member,
      )
      return resumeDsh03MemberSession(toolkit, input)
    },
    resolveVerifierConfinement: (ctx, session) =>
      resolveSharedVerifierConfinement(toolkit, ctx, session),
    bindMemberWorkspaces: async (input) => {
      await toolkit.isolation.authorizeWorkspaces(input.workspaceAuthority, input.memberName, input)
      return bindDsh03MemberWorkspaces(toolkit, assignments, input)
    },
    registerRequestFailureHook: registerDsh03RequestFailureHook,
    verifyPreStepBoundary: ({ ctx, agent }) => {
      const assigned = assignments.get(agent.session)
      return assigned === undefined
        ? { ok: true }
        : toolkit.isolation.verifyIsolatedBoundary(ctx, agent.session, assigned)
    },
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
