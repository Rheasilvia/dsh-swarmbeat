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
  readonly stoppedHint?: string | undefined
  readonly swarmId?: string
  readonly head?: number
  readonly channels?: readonly string[]
  readonly channelsEnabled?: boolean
}

function formatMemberState(row: StatusMemberRow): string {
  const hold = row.pauseState ? `, manual ${row.pauseState}` : row.paused ? ', paused' : ''
  return row.state + hold + (row.phase === 'failed' ? ', last turn failed' : '')
}

function resolveStatusChannels(
  status: SwarmStatusRenderInput | SwarmStatusSnapshot,
  options: StatusRenderOptions,
): readonly string[] {
  const channels =
    options.channels ??
    ('channels' in status ? status.channels : undefined) ??
    status.members.flatMap((member) => member.channels ?? [])
  return [...new Set(channels)].filter((ch) => ch.length > 0 && ch !== 'main' && ch !== '*')
}

export function formatSwarmStatusMarkdown(
  status: SwarmStatusRenderInput | SwarmStatusSnapshot,
  options: StatusRenderOptions = {},
): string {
  const rows = status.members
  const ready = rows.filter((row) => !row.paused && !row.pauseState)
  const waiting = ready.filter((row) => row.state === 'waiting').length
  const stopped = ready.filter((row) => row.state === 'stopped').length
  const swarmId = options.swarmId ?? ('swarmId' in status ? (status.swarmId ?? '') : '')
  const titleOrId = status.title || swarmId
  const header = `swarm status (${titleOrId})`
  const hint = options.stoppedHint ?? 'wake via post_message to:["@name"]'
  const stoppedSuffix = stopped > 0 ? `, ${String(stopped)} stopped (${hint})` : ''
  const counts = `${String(rows.length)} agent(s), ${String(waiting)} waiting${stoppedSuffix}`
  const lines = [header, counts]
  for (const row of rows) {
    const lastPost = row.last_post || '—'
    const { thread_id, task_id } = row
    const refs =
      thread_id !== undefined || task_id !== undefined
        ? `, add refs ${JSON.stringify({ thread_id, task_id })}`
        : ''
    lines.push(`- **@${row.name}** (${formatMemberState(row)}), last seen ${lastPost}${refs}`)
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
  const head = options.head ?? status.head ?? 0
  const tailFromSeq = Number(status.tail_from_seq ?? 0)
  const killedCount = Number(status.killedCount ?? 0)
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
      formatMemberState(row),
      row.pauseState ? 'explicit resume required' : row.parked_on || '—',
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
