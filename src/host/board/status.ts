import type { MemberManualPauseState, MemberTaskReference, SwarmStatusSnapshot } from '@shared'

export interface StatusMemberRow extends MemberTaskReference {
  readonly name: string
  readonly state: string
  readonly phase?: string
  readonly paused?: boolean
  readonly pauseState?: MemberManualPauseState
  readonly parked_on?: string
  readonly read?: number
  readonly last_post?: string
  readonly last_park_blocked_seq?: number
  readonly unread?: number
  readonly channels?: readonly string[]
  readonly node?: string
  readonly last_seen?: string
}

export interface SwarmStatusRenderInput {
  readonly title?: string
  readonly swarmId?: string
  readonly head?: number
  readonly tail_from_seq?: number
  readonly killedCount?: number
  readonly members: readonly StatusMemberRow[]
  readonly channels?: readonly string[]
}

export interface StatusRenderOptions {
  readonly swarmId?: string
  readonly head?: number
  readonly channels?: readonly string[]
  readonly channelsEnabled?: boolean
}

function collectNonMainChannels(
  members: readonly StatusMemberRow[],
  explicitChannels?: readonly string[],
): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const source =
    explicitChannels !== undefined
      ? explicitChannels
      : members.flatMap((member) => member.channels ?? [])
  for (const ch of source) {
    if (ch.length === 0 || ch === 'main' || ch === '*' || seen.has(ch)) continue
    seen.add(ch)
    out.push(ch)
  }
  return out
}

function resolveStatusChannels(
  status: SwarmStatusRenderInput | SwarmStatusSnapshot,
  options: StatusRenderOptions,
): readonly string[] {
  const statusChannels = 'channels' in status ? status.channels : undefined
  return collectNonMainChannels(status.members, options.channels ?? statusChannels)
}

export function formatSwarmStatusMarkdown(
  status: SwarmStatusRenderInput | SwarmStatusSnapshot,
  options: StatusRenderOptions = {},
): string {
  const rows = status.members
  const waiting = rows.filter((row) => row.state === 'waiting').length
  const stopped = rows.filter((row) => row.state === 'stopped').length
  const swarmId = options.swarmId ?? ('swarmId' in status ? (status.swarmId ?? '') : '')
  const titleOrId = status.title && status.title.length > 0 ? status.title : swarmId
  const header = `swarm status (${titleOrId})`
  const stoppedSuffix =
    stopped > 0 ? `, ${String(stopped)} stopped (a post naming one revives it)` : ''
  const counts = `${String(rows.length)} agent(s), ${String(waiting)} waiting${stoppedSuffix}`
  const lines = [header, counts]
  for (const row of rows) {
    const lastPost = row.last_post || '—'
    const stateText =
      row.pauseState !== undefined
        ? `${row.state}, manual ${row.pauseState}`
        : row.paused === true
          ? `${row.state}, paused`
          : row.state
    const phase = row.phase === 'failed' ? ', last turn failed' : ''
    const { thread_id, task_id } = row
    const refs =
      thread_id !== undefined || task_id !== undefined
        ? `, add refs ${JSON.stringify({ thread_id, task_id })}`
        : ''
    lines.push(`- **@${row.name}** (${stateText}${phase}), last seen ${lastPost}${refs}`)
  }
  if (options.channelsEnabled !== false) {
    const channels = ['#main', ...resolveStatusChannels(status, options).map((ch) => `#${ch}`)]
    lines.push(`channels: ${channels.join(', ')}`)
  }
  lines.push(`board: local (${swarmId})`)
  return lines.join('\n')
}

export function formatMonitorStatusMarkdown(
  status: SwarmStatusRenderInput | SwarmStatusSnapshot,
  options: StatusRenderOptions = {},
): string {
  const rows = status.members
  const head = options.head ?? ('head' in status && status.head !== undefined ? status.head : 0)
  const tailFromSeq =
    'tail_from_seq' in status && status.tail_from_seq !== undefined
      ? Number(status.tail_from_seq)
      : 0
  const killedCount =
    'killedCount' in status && status.killedCount !== undefined ? Number(status.killedCount) : 0
  const lines = [`swarm status (board #${String(head)})`, `head: #${String(head)}`]
  if (tailFromSeq > 0) {
    lines.push(`tail_from_seq: #${String(tailFromSeq)}`)
  }
  if (killedCount > 0) {
    lines.push(`${String(killedCount)} killed omitted`)
  }
  const showParkBlocked = rows.some(
    (row) => (Number(row.last_park_blocked_seq) || 0) > (Number(row.read) || 0),
  )
  const showChannels =
    options.channelsEnabled !== false && resolveStatusChannels(status, options).length > 0
  const showNode = rows.some((row) => typeof row.node === 'string' && row.node.length > 0)

  const headers = ['member', 'state', 'parked on', 'read', 'last post']
  if (showParkBlocked) headers.push('park blocked')
  if (showChannels) headers.push('channels', 'unread')
  if (showNode) headers.push('node', 'last seen')

  lines.push(`| ${headers.join(' | ')} |`)
  lines.push(`|${headers.map(() => '---').join('|')}|`)

  if (rows.length === 0) {
    lines.push('no live members')
    return lines.join('\n')
  }

  for (const row of rows) {
    const readSeq = Number(row.read) || 0
    const cells = [
      `@${row.name}`,
      row.phase === 'failed' ? row.state + ', last turn failed' : row.state,
      row.parked_on || '—',
      `#${String(readSeq)}`,
      row.last_post || '—',
    ]
    if (showParkBlocked) {
      const blockedSeq = Number(row.last_park_blocked_seq) || 0
      cells.push(blockedSeq > readSeq ? `#${String(blockedSeq)}` : '—')
    }
    if (showChannels) {
      const memberChannels = row.channels ?? []
      cells.push(memberChannels.length > 0 ? memberChannels.map((ch) => `#${ch}`).join(' ') : '—')
      cells.push(String(row.unread ?? 0))
    }
    if (showNode) {
      cells.push(row.node || '—')
      cells.push(row.last_seen || row.last_post || '—')
    }
    lines.push(`| ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}
