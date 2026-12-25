import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { MemberConfinementState } from '@shared'
import { canonicalizePath, isSamePath } from '@host/platform'
import { SWARM_DENIED_BUILTIN_TOOLS } from '../plugins/tool-definitions.ts'
import { lookupOptionalService, type DshSandboxPolicyService } from '../dsh-compat.ts'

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

function reviewCommandError(
  tool: string | undefined,
  args: unknown,
  verifier: boolean,
): string | undefined {
  if (typeof args !== 'object' || args === null) return
  const input = args as Record<string, unknown>
  const source =
    tool === 'bash' || tool === 'pwsh'
      ? input['command']
      : tool === 'terminal_send'
        ? input['text']
        : tool === 'cua_run_code' || tool === 'run_code'
          ? input['code']
          : undefined
  if (typeof source !== 'string') return
  if (/(?:^|[;&|\n])\s*(?:\/bin\/)?chmod\s+(?:-R\s+)?0?777\s/.test(source))
    return 'Keep permissions private. A Verifier is read-only. Have a Worker save evidence.'
  const server = /\b(?:chromium|firefox|webkit)\.launchServer\s*\(\s*(\{[^{}()]*)?/g
  const client = /\b(?:chromium|firefox|webkit)\.connect(?:OverCDP)?\s*\(/
  const unsafe =
    /--remote-(?:allow-origins=['"]?\*|debugging-address=['"]?(?:0\.0\.0\.0|::))/.test(source) ||
    (verifier && client.test(source)) ||
    [...source.matchAll(server)].some(
      (match) =>
        verifier ||
        !/[{,]\s*['"]?host['"]?\s*:\s*['"](?:127\.0\.0\.1|::1|localhost)['"]/.test(match[1] ?? ''),
    )
  if (unsafe)
    return 'Keep Verifier checks read-only. Use a one-shot local browser in a Worker and share results, not a browser control endpoint.'
}

export function restrictBuiltinTools(
  agent: Agent,
  hasVerifier: () => boolean,
  extraDenied: readonly string[] = [],
  verifier = false,
): readonly (() => void)[] {
  const deny = [...new Set([...SWARM_DENIED_BUILTIN_TOOLS, ...extraDenied])].filter(
    (name) => name !== 'run_code',
  )
  const release = agent.ctx.tools.restrict({ deny })
  if (typeof agent.ctx.tools.guard !== 'function') return [release]
  try {
    const blocked = new Set(extraDenied)
    const guardDispose = agent.ctx.tools.guard((execution: unknown) => {
      if (typeof execution !== 'object' || execution === null) return undefined
      const rec = execution as {
        readonly tool?: unknown
        readonly name?: unknown
        readonly arguments?: unknown
      }
      const toolName =
        typeof rec.tool === 'string'
          ? rec.tool
          : typeof rec.name === 'string'
            ? rec.name
            : undefined
      if (toolName !== undefined && blocked.has(toolName)) {
        return `SwarmBeat duty restriction: tool "${toolName}" is denied for this member.`
      }
      return hasVerifier() ? reviewCommandError(toolName, rec.arguments, verifier) : undefined
    })
    return typeof guardDispose === 'function' ? [release, guardDispose] : [release]
  } catch (error) {
    release()
    throw error
  }
}

export function readSandboxMode(
  sandboxPolicy: DshSandboxPolicyService | undefined,
  session: Agent['session'],
): string | undefined {
  if (sandboxPolicy === undefined) return undefined
  if (typeof sandboxPolicy.overrideOf === 'function') {
    const ov = sandboxPolicy.overrideOf(session)
    if (ov !== undefined) return ov
  }
  if (typeof sandboxPolicy.resolve === 'function') {
    return sandboxPolicy.resolve({ session })?.mode
  }
  return sandboxPolicy.defaultMode
}

export function resolveVerifierSandboxConfinement(
  ctx: Context,
  session: Agent['session'],
): MemberConfinementState {
  const sandboxPolicy = lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined) return 'unverified'
  if (readSandboxMode(sandboxPolicy, session) === 'read-only') return 'verified'
  const appender = session as unknown as { append?: (type: string, data: unknown) => void }
  if (typeof appender.append === 'function') {
    try {
      appender.append('sandbox/mode', { mode: 'read-only', source: 'verifier_confinement' })
      if (readSandboxMode(sandboxPolicy, session) === 'read-only') return 'verified'
    } catch {
      return 'unverified'
    }
  }
  return 'unverified'
}
