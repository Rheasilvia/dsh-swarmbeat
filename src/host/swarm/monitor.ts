import type { Board } from '@host/board'
import {
  deriveMemberState,
  isAuxiliaryMember,
  isCoordinatorMember,
  isMemberWakeBlocked,
  type SwarmMemberRecord,
} from '@shared'
import { currentRoundTaskIds, reviewerIssue } from './tasks/review.ts'

export function available(member: SwarmMemberRecord) {
  return !isMemberWakeBlocked(member, false) && !member.paused && member.phase !== 'failed'
}

export function assessStall(board: Board, recipient?: SwarmMemberRecord) {
  const members = board.allMembers().filter((m) => !m.killed && !m.retired && !isAuxiliaryMember(m))
  const coordinator = board.coordinator()
  if (
    !coordinator ||
    !available(coordinator) ||
    members.some((m) => m.name !== recipient?.name && deriveMemberState(m) === 'working')
  )
    return null

  const workers = members.filter((m) => !isCoordinatorMember(m))
  if (!workers.some(available)) return null
  const start = board.currentRoundStartSeq()
  const snapshot = board.tasksSnapshot()
  const ids = currentRoundTaskIds(board, snapshot.tasks)
  const targets = new Set<string>()
  const posts = board
    .posts()
    .filter((p) => p.seq > start && !isAuxiliaryMember(board.member(p.agent)))
  const revisions: [string, number][] = []
  if (ids.size) {
    for (const task of snapshot.tasks) {
      if (!ids.has(task.id) || task.state === 'done') continue
      const wait = task.waiting
      if (wait?.provider_type === 'user' || wait?.provider_type === 'external') continue
      revisions.push([task.id, task.revision])
      if (
        task.review_policy === 'independent' &&
        reviewerIssue(board, task.reviewer_id, task.owner)
      ) {
        if (!task.reviewer_id || !board.member(task.reviewer_id)?.manual_pause)
          targets.add(coordinator.name)
        continue
      }
      const name =
        board.tasks.reviewStatus(task) === 'pending'
          ? task.reviewer_id
          : wait?.provider_type === 'member'
            ? wait.provider_id
            : task.owner
      const owner = name && board.member(name.replace(/^@/u, ''))
      if (!owner || owner.killed || owner.retired) targets.add(coordinator.name)
      else if (available(owner)) targets.add(owner.name)
    }
  } else {
    for (const worker of workers) {
      if (!available(worker)) continue
      const last = posts.findLast(
        (p) =>
          p.agent === worker.name ||
          (p.route?.selectors.includes('@' + worker.name) &&
            p.route.targets.some((t) => t.member === worker.name && !t.suppressed)),
      )
      if (last) targets.add(last.agent === worker.name ? coordinator.name : worker.name)
    }
  }
  if (!targets.size) return null
  targets.add(coordinator.name)
  return {
    key: JSON.stringify([start, posts.at(-1)?.seq, revisions]),
    hasEvidence: posts.length > 0,
    targets,
  }
}
