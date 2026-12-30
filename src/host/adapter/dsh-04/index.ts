import { defineProvider } from '../shared/provider.ts'
import { Dsh04BoundaryRegistry } from './boundary.ts'
import { registerDsh04RequestFailureHook, registerDsh04WorkspaceLifecycleHooks } from './hooks.ts'
import { resumeDsh04MemberSession } from './resume.ts'
import { createDsh04MemberSession } from './spawn.ts'
import {
  bindDsh04MemberWorkspaces,
  checkDsh04WorkspacePreflight,
  resolveDsh04VerifierConfinement,
} from './workspace.ts'

export const { createProvider, createProviderPlugin } = defineProvider((toolkit) => {
  const boundaries = new Dsh04BoundaryRegistry()
  return {
    line: '0.4',
    checkWorkspacePreflight: (input) => checkDsh04WorkspacePreflight(toolkit, input),
    createMemberSession: (input) => createDsh04MemberSession(toolkit, boundaries, input),
    resumeMemberSession: (input) => resumeDsh04MemberSession(toolkit, boundaries, input),
    bindMemberWorkspaces: (input) => bindDsh04MemberWorkspaces(toolkit, boundaries, input),
    resolveVerifierConfinement: (ctx, session) =>
      resolveDsh04VerifierConfinement(toolkit, ctx, session),
    registerRequestFailureHook: registerDsh04RequestFailureHook,
    registerWorkspaceLifecycleHooks: (ctx, handlers) =>
      registerDsh04WorkspaceLifecycleHooks(toolkit, ctx, handlers),
    verifyPreStepBoundary: ({ ctx, agent }) => {
      const result = boundaries.verify(toolkit, ctx, agent.session)
      return result.ok ? { ok: true } : { ok: false, reason: result.reason }
    },
  }
})

export type * from './sdk.ts'
export type { DshWorkingDirectoryHost } from '@host/compat'
