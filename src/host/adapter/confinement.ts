import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MemberConfinementState } from '@shared'
import { canonicalizePath, isSamePath } from '@host/platform'
import { SWARM_DENIED_BUILTIN_TOOLS } from '../plugins/tool-definitions.ts'
import { lookupOptionalService } from '../dsh-compat.ts'

export interface WritableRootGrantContext {
  readonly ctx: Context
  readonly session: Agent['session']
  readonly activeWorkingDirectory: string | undefined
  readonly registeredDirs: string[]
  readonly disposers: Array<() => void>
}

export function grantSessionWritableRoot(
  grantCtx: WritableRootGrantContext,
  directory: string,
): void {
  mkdirSync(directory, { recursive: true })
  const physicalDirectory = canonicalizePath(directory)
  if (
    grantCtx.activeWorkingDirectory !== undefined &&
    isSamePath(grantCtx.activeWorkingDirectory, physicalDirectory)
  ) {
    return
  }
  if (grantCtx.registeredDirs.some((existing) => isSamePath(existing, physicalDirectory))) {
    return
  }
  const sandboxPolicy = lookupOptionalService(grantCtx.ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.registerWritableRoot !== 'function') {
    return
  }
  grantCtx.registeredDirs.push(physicalDirectory)
  const dispose = sandboxPolicy.registerWritableRoot(grantCtx.session, physicalDirectory)
  grantCtx.disposers.push(dispose)
}

export function restrictBuiltinTools(
  agent: Agent,
  extraDenied: readonly string[] = [],
): readonly (() => void)[] {
  const deny = [...new Set([...SWARM_DENIED_BUILTIN_TOOLS, ...extraDenied])]
  const disposers: Array<() => void> = [agent.ctx.tools.restrict({ deny })]
  if (extraDenied.length > 0 && typeof agent.ctx.tools.guard === 'function') {
    const blocked = new Set(extraDenied)
    const guardDispose = agent.ctx.tools.guard((execution: unknown) => {
      if (typeof execution !== 'object' || execution === null) return undefined
      const rec = execution as { readonly tool?: unknown; readonly name?: unknown }
      const toolName =
        typeof rec.tool === 'string'
          ? rec.tool
          : typeof rec.name === 'string'
            ? rec.name
            : undefined
      if (toolName !== undefined && blocked.has(toolName)) {
        return `SwarmBeat duty restriction: tool "${toolName}" is denied for this member.`
      }
      return undefined
    })
    if (typeof guardDispose === 'function') disposers.push(guardDispose)
  }
  return disposers
}

export function resolveVerifierSandboxConfinement(
  ctx: Context,
  session: Agent['session'],
): MemberConfinementState {
  const sandboxPolicy = lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined) return 'unverified'
  const readMode = (): string | undefined => {
    if (typeof sandboxPolicy.overrideOf === 'function') {
      const ov = sandboxPolicy.overrideOf(session)
      if (ov !== undefined) return ov
    }
    if (typeof sandboxPolicy.resolve === 'function') {
      return sandboxPolicy.resolve({ session })?.mode
    }
    return sandboxPolicy.defaultMode
  }
  if (readMode() === 'read-only') return 'verified'
  const appender = session as unknown as { append?: (type: string, data: unknown) => void }
  if (typeof appender.append === 'function') {
    try {
      appender.append('sandbox/mode', { mode: 'read-only', source: 'verifier_confinement' })
      if (readMode() === 'read-only') return 'verified'
    } catch {
      return 'unverified'
    }
  }
  return 'unverified'
}
