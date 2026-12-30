import type { Session } from '@deepseek-ai/dsh-session'
import type { PinnedWorkspace } from '@host/adapter'
import { defineProvider } from '../shared/provider.ts'
import { resolveSharedVerifierConfinement } from '../shared/setup.ts'
import { registerDsh03RequestFailureHook, registerDsh03WorkspaceLifecycleHooks } from './hooks.ts'
import { resumeDsh03MemberSession } from './resume.ts'
import { createDsh03MemberSession } from './spawn.ts'
import { bindDsh03MemberWorkspaces } from './workspace.ts'

export const { createProvider, createProviderPlugin } = defineProvider((toolkit) => {
  const assignments = new WeakMap<Session, readonly PinnedWorkspace[]>()
  return {
    line: '0.3',
    createMemberSession: (input) => createDsh03MemberSession(toolkit, input),
    resumeMemberSession: (input) => resumeDsh03MemberSession(toolkit, input),
    bindMemberWorkspaces: (input) => bindDsh03MemberWorkspaces(toolkit, assignments, input),
    resolveVerifierConfinement: (ctx, session) =>
      resolveSharedVerifierConfinement(toolkit, ctx, session),
    registerRequestFailureHook: registerDsh03RequestFailureHook,
    registerWorkspaceLifecycleHooks: registerDsh03WorkspaceLifecycleHooks,
    verifyPreStepBoundary: ({ ctx, agent }) => {
      const assigned = assignments.get(agent.session)
      return assigned === undefined
        ? { ok: true }
        : toolkit.isolation.verifyIsolatedBoundary(ctx, agent.session, assigned)
    },
  }
})

export type * from './sdk.ts'
