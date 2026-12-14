import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { Member } from './context.ts'

interface Transcript {
  readonly session: {
    readonly inheritedEventCount: number
    snapshotEvents(): readonly SessionEvent[]
  }
}

interface RecordedCall {
  readonly name: string
  readonly args: string
}

const EDIT_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch'])
const INVESTIGATION_TOOLS = new Set(['read', 'grep', 'glob'])

function emptyPage(text: string) {
  try {
    const page: unknown = JSON.parse(text)
    return (
      typeof page === 'object' &&
      page !== null &&
      'ok' in page &&
      page.ok === true &&
      'messages' in page &&
      Array.isArray(page.messages) &&
      !page.messages.length
    )
  } catch {
    return false
  }
}

function parseArgsObject(raw: string): object | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

function normalizePath(path: string): string {
  const trimmed = path.trim()
  if (trimmed === '/') return '/'
  return trimmed.replace(/\/+$/, '')
}

function isScratchPath(path: string): boolean {
  const normalized = normalizePath(path)
  return normalized === '/tmp' || normalized.startsWith('/tmp/')
}

function patchPaths(input: string): string[] {
  const paths: string[] = []
  for (const line of input.split('\n')) {
    const match = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line)
    if (match?.[1]) {
      paths.push(match[1].trim())
      continue
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line)
    if (move?.[1]) paths.push(move[1].trim())
  }
  return paths
}

function isWorkspaceEdit(tool: string, rawArgs: string): boolean {
  const args = parseArgsObject(rawArgs)
  if (!args) return true
  if (tool === 'apply_patch') {
    const input = 'input' in args && typeof args.input === 'string' ? args.input : ''
    const paths = patchPaths(input)
    return !paths.length || paths.some((path) => !isScratchPath(path))
  }
  const path =
    'file_path' in args && typeof args.file_path === 'string'
      ? args.file_path
      : 'path' in args && typeof args.path === 'string'
        ? args.path
        : ''
  if (!path.trim()) return true
  return !isScratchPath(path)
}

function scalarField(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return ''
}

function investigationKey(tool: string, rawArgs: string): string | null {
  const args = parseArgsObject(rawArgs)
  if (!args) return null
  if (tool === 'read') {
    const filePath = 'file_path' in args && typeof args.file_path === 'string' ? args.file_path : ''
    if (!filePath.trim()) return null
    const offset = 'offset' in args ? scalarField(args.offset) : ''
    const limit = 'limit' in args ? scalarField(args.limit) : ''
    return `read|${normalizePath(filePath)}|${offset}|${limit}`
  }
  if (tool === 'grep') {
    const pattern = 'pattern' in args && typeof args.pattern === 'string' ? args.pattern : ''
    if (!pattern) return null
    const path = 'path' in args && typeof args.path === 'string' ? normalizePath(args.path) : ''
    const include = 'include' in args && typeof args.include === 'string' ? args.include : ''
    return `grep|${pattern}|${path}|${include}`
  }
  if (tool === 'glob') {
    const pattern = 'pattern' in args && typeof args.pattern === 'string' ? args.pattern : ''
    if (!pattern) return null
    const path = 'path' in args && typeof args.path === 'string' ? normalizePath(args.path) : ''
    return `glob|${pattern}|${path}`
  }
  return null
}

export function attribution(
  agents: ReadonlyMap<string, Transcript>,
  roster: readonly Member[],
  setup: Readonly<Record<string, number>> = {},
) {
  const counts = {
    empty_read_board_polls: 0,
    park_guard_triggers: 0,
    coordinator_file_edits: 0,
    coordinator_workspace_edits: 0,
    repeated_investigation: 0,
  }
  for (const member of roster) {
    const agent = member.dsh_session_id && agents.get(member.dsh_session_id)
    if (!agent) return null
    const calls = new Map<string, RecordedCall>()
    const seenInvestigations = new Set<string>()
    let skip = setup[member.name] ?? 0
    const { session } = agent
    for (const event of session.snapshotEvents().slice(session.inheritedEventCount)) {
      if (skip > 0) {
        if (event.type === 'turn/end') skip--
        continue
      }
      if (event.type === 'user/message') {
        const source = event.data.source
        if (source.kind === 'agy-swarm/board-wake' && source.reason === 'park_guard')
          counts.park_guard_triggers++
      }
      if (event.type === 'tool/call')
        calls.set(event.data.callId, { name: event.data.name, args: event.data.arguments })
      if (event.type !== 'tool/result') continue
      const message = event.data.message
      const call = calls.get(message.toolCallId)
      calls.delete(message.toolCallId)
      if (!call || message.isError) continue
      if (
        call.name === 'read_board' &&
        message.content.some((p) => p.type === 'text' && emptyPage(p.text))
      )
        counts.empty_read_board_polls++
      if (member.name === 'coordinator' && EDIT_TOOLS.has(call.name)) {
        counts.coordinator_file_edits++
        if (isWorkspaceEdit(call.name, call.args)) counts.coordinator_workspace_edits++
      }
      if (INVESTIGATION_TOOLS.has(call.name)) {
        const key = investigationKey(call.name, call.args)
        if (key) {
          if (seenInvestigations.has(key)) counts.repeated_investigation++
          else seenInvestigations.add(key)
        }
      }
    }
  }
  return counts
}
