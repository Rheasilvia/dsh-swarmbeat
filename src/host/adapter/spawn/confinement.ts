import { isAbsolute, resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { WorkspaceDescriptor } from '@shared'
import { canonicalizeExistingAncestor, isPathWithin, isSamePath } from '@host/platform'
import { SWARM_DENIED_BUILTIN_TOOLS } from '@host/plugins'

const OUTSIDE_REVIEW =
  'Read only the assigned workspace. Use supplied board or task evidence and request missing proof from the owner.'

function reviewAccessError(
  tool: string | undefined,
  args: unknown,
  roots: readonly string[],
): string | undefined {
  if (typeof args !== 'object' || args === null) return
  const input = args as Record<string, unknown>
  const shell = tool === 'bash' || tool === 'pwsh'
  if (
    (shell || tool === 'cua_run_code' || tool === 'run_code') &&
    (input['sandbox_permissions'] === 'workspace-write' ||
      input['sandbox_permissions'] === 'danger-full-access')
  )
    return 'Verifier access stays read-only. Ask a Worker for checks that require writes.'
  let path: unknown
  switch (tool) {
    case 'read':
      path = input['file_path']
      break
    case 'glob':
    case 'grep': {
      const pattern = tool === 'glob' ? input['pattern'] : input['include']
      if (
        typeof pattern === 'string' &&
        (isAbsolute(pattern) || pattern.split(/[\\/]/u).includes('..'))
      )
        return OUTSIDE_REVIEW
      path = input['path']
      break
    }
    case 'pwsh':
    case 'bash':
      path = input['workdir']
      break
    default:
      return
  }
  const root = roots[0]
  const inside = (target: string) =>
    roots.some((dir) => isSamePath(dir, target) || isPathWithin(dir, target))
  let cwd = root
  if (typeof path === 'string') {
    if (!root || /^~(?:[\\/]|$)/u.test(path)) return OUTSIDE_REVIEW
    cwd = canonicalizeExistingAncestor(resolve(root, path))
    if (!inside(cwd)) return OUTSIDE_REVIEW
  }
  const command = input['command']
  if (!shell || typeof command !== 'string') return
  for (const word of command.split(/[\s;&|'"<>()[\]]+/u)) {
    if (!/^\.\.(?:[\\/]|$)/u.test(word)) continue
    const operand = tool === 'pwsh' ? word.replaceAll('\\', '/') : word
    if (!cwd || !inside(canonicalizeExistingAncestor(resolve(cwd, operand)))) return OUTSIDE_REVIEW
  }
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
  verifierWorkspaces?: readonly WorkspaceDescriptor[],
): readonly (() => void)[] {
  const deny = [...new Set([...SWARM_DENIED_BUILTIN_TOOLS, ...extraDenied])].filter(
    (name) => name !== 'run_code',
  )
  const release = agent.ctx.tools.restrict({ deny })
  if (typeof agent.ctx.tools.guard !== 'function') return [release]
  try {
    const blocked = new Set(extraDenied)
    const roots = verifierWorkspaces?.map((workspace) =>
      canonicalizeExistingAncestor(workspace.path),
    )
    const guardDispose = agent.ctx.tools.guard(
      (execution: {
        readonly name?: string
        readonly tool?: string
        readonly arguments?: unknown
      }) => {
        const toolName = execution.name ?? execution.tool
        if (toolName && blocked.has(toolName)) {
          return `SwarmBeat duty restriction: tool "${toolName}" is denied for this member.`
        }
        if (roots) {
          const error = reviewAccessError(toolName, execution.arguments, roots)
          if (error) return error
        }
        return hasVerifier()
          ? reviewCommandError(toolName, execution.arguments, roots !== undefined)
          : undefined
      },
    )
    return [release, guardDispose]
  } catch (error) {
    release()
    throw error
  }
}
