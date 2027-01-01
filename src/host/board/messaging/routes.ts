import {
  isMemberWakeBlocked,
  isMonitorMember,
  isUserTellPost,
  matchGroupMembers,
  normalizedSelectors,
  seesAllChannels,
  type BoardPostRecord,
  type PostRoute,
  type RouteTarget,
  type SwarmMemberRecord,
} from '@shared'
import type { AppendPostInput, BoardOptions } from '../types.ts'
import type { PostExecutionParts } from './posting.ts'

type RouteState = Pick<PostExecutionParts, 'roster' | 'ch' | 'tasks' | 'events'>

function expand(state: RouteState, author: string, selectors: readonly string[]) {
  const members = state.roster.membersMap
  const via = new Map<string, boolean>()
  const add = (name: string, channel = false) => {
    if (name !== author && (!via.has(name) || !channel)) via.set(name, channel)
  }
  for (const selector of selectors) {
    if (selector === '@all') {
      for (const member of members.values()) {
        if (!member.killed && !member.retired) add(member.name)
      }
    } else if (selector.startsWith('@#')) {
      const channel = selector.slice(2)
      if (channel === 'main') throw new Error('Use "@all" instead of "@#main" in to.')
      const value = state.ch.channelsMap.get(channel)
      if (!value || value.archived)
        throw new Error(`Unknown or archived channel in to: ${selector}`)
      for (const member of members.values()) {
        if (member.killed || member.retired) continue
        if (
          seesAllChannels(member) ||
          member.channels.includes('*') ||
          member.channels.includes(channel)
        ) {
          add(member.name, true)
        }
      }
    } else if (selector.startsWith('group:')) {
      const matches = matchGroupMembers(selector.slice(6), members.keys())
      if (!matches.length) throw new Error(`Unknown group in to: ${selector}`)
      for (const name of matches) add(name)
    } else if (selector.startsWith('@') && members.has(selector.slice(1))) {
      add(selector.slice(1))
    } else {
      throw new Error(
        `Invalid or unknown recipient in to: ${JSON.stringify(selector)}. Use ["@name"], e.g. ["@coordinator"].`,
      )
    }
  }
  return via
}

function collaborators(state: RouteState, sender: string, target: string) {
  const events = state.events.all()
  const start = events.findLast((e) => e.type === 'swarm_reopened')?.event_seq ?? 0
  return events.some(
    (e) =>
      e.type === 'member_added' &&
      e.event_seq > start &&
      ((e.actor === sender && e.object_id === target) ||
        (e.actor === target && e.object_id === sender)),
  )
}

function reviewVersion(state: RouteState, sender: string, target: string, taskId?: string) {
  if (!taskId) return
  const task = state.tasks?.getTask(taskId)
  if (!task || task.state === 'done' || task.state === 'todo') return
  if (!(
    (task.owner === sender && task.reviewer_id === target) ||
    (task.owner === target && task.reviewer_id === sender)
  ))
    return
  const events = state.events.all()
  const start = events.findLast((e) => e.type === 'swarm_reopened')?.event_seq ?? 0
  if (
    events.some(
      (e) =>
        e.event_seq > start &&
        e.object_id === taskId &&
        (e.type === 'task_assigned' ||
          e.type === 'task_created' ||
          e.type === 'task_reviewer_assigned'),
    )
  ) {
    return task.assignment_version
  }
}

function authority(
  state: RouteState,
  agent: string,
  member: string,
  selectors: readonly string[],
  alert: boolean,
  taskId?: string,
): Pick<RouteTarget, 'authority' | 'assignment_version'> {
  const sender = state.roster.membersMap.get(agent)
  if (sender && selectors.includes('@' + member)) {
    if (sender.role === 'coordinator') return { authority: 'coordinator' }
    if (selectors.length === 1) {
      if (isMonitorMember(sender)) return { authority: alert ? 'monitor' : 'notify' }
      if (collaborators(state, agent, member)) return { authority: 'collaborator' }
      const version = reviewVersion(state, agent, member, taskId)
      if (version !== undefined) return { authority: 'review', assignment_version: version }
    }
  }
  return { authority: 'notify' }
}

function suppression(
  target: SwarmMemberRecord,
  finished: boolean,
  canRevive: boolean,
  direct: boolean,
): RouteTarget['suppressed'] {
  if (isMemberWakeBlocked(target, finished)) {
    if (target.killed) return 'killed'
    if (target.retired) return 'retired'
    if (target.manual_pause) return 'manual_pause'
    return 'finished'
  }
  if (target.status === 'stopped' && !canRevive)
    return direct ? 'no_current_collaboration' : 'broadcast'
}

export function resolveRoute(
  state: RouteState,
  input: AppendPostInput,
  author: string,
  taskId?: string,
): PostRoute {
  if (!Array.isArray(input.to))
    throw new Error('to is required. Use [] for a board-only post or ["@name"] to address someone.')
  const selectors = normalizedSelectors(input.to)
  const targets: RouteTarget[] = []
  for (const [name, viaChannel] of expand(state, author, selectors)) {
    const member = state.roster.membersMap.get(name)!
    const grant = authority(state, author, name, selectors, input.monitorAlert === true, taskId)
    const suppressed = suppression(
      member,
      state.roster.finished,
      grant.authority !== 'notify',
      selectors.includes('@' + name),
    )
    targets.push({
      member: name,
      ...grant,
      ...(viaChannel ? { via_channel: true } : {}),
      ...(suppressed ? { suppressed } : {}),
    })
  }
  return Object.freeze({
    selectors: Object.freeze(selectors),
    targets: Object.freeze(targets.map((target) => Object.freeze(target))),
  })
}

export function allowsDelivery(
  state: RouteState &
    Pick<PostExecutionParts, 'receipts'> & {
      canDeliverMonitorAlert: BoardOptions['canDeliverMonitorAlert']
    },
  member: SwarmMemberRecord,
  post: BoardPostRecord,
): boolean {
  if (state.roster.monitorInactive(member)) return false
  if (!post.route && !state.receipts.hasTargetsFor(post.seq)) return false
  if (state.receipts.blocksDelivery(post.seq, member.name)) return false
  const alert = post.route?.targets[0]
  if (alert?.authority === 'monitor')
    return (
      alert.member === member.name &&
      !alert.suppressed &&
      state.canDeliverMonitorAlert?.(post.seq, member) === true
    )
  const target = post.route?.targets.find((t) => t.member === member.name)
  if (
    target?.suppressed &&
    (target.suppressed !== 'manual_pause' || member.manual_pause || member.status !== 'working')
  )
    return false
  if (post.assign_ver !== undefined) {
    const task = post.task_id && state.tasks?.getTask(post.task_id)
    if (
      !task ||
      task.brief_seq !== post.seq ||
      task.owner !== member.name ||
      task.assignment_version !== post.assign_ver + 1
    )
      return false
  }
  if (member.status !== 'stopped' && target?.authority !== 'review') return true
  if (!post.route || !target || target.authority === 'notify') return false
  const sender = state.roster.membersMap.get(post.agent)
  const senderBlocked =
    sender === undefined
      ? true
      : isUserTellPost(post)
        ? state.roster.finished
        : isMemberWakeBlocked(sender, state.roster.finished)
  if (senderBlocked) return false
  const current = authority(
    state,
    post.agent,
    member.name,
    post.route.selectors,
    false,
    post.task_id,
  )
  return (
    current.authority === target.authority &&
    current.assignment_version === target.assignment_version
  )
}
