import type { ForkSourceState, SwarmMemberRole } from './types.ts'

export interface ForkNoticeOptions {
  readonly sourceConversationId: string
  readonly workspacePath?: string
  readonly sourceWorkspacePath?: string
  readonly oldArtifactDir?: string
  readonly newArtifactDir?: string
  readonly droppedSubagents?: boolean
  readonly canceledTasks?: boolean
  readonly notes?: readonly string[]
}

export interface ForkPreambleOptions {
  readonly target: string
  readonly source: string
  readonly sourceState?: ForkSourceState
}

export interface ModelSwitchNoticeOptions {
  readonly actor: string
  readonly model: string
  readonly isSelf: boolean
  readonly targetRole?: SwarmMemberRole
}

export interface QuotaWarningNoticeOptions {
  readonly model: string
  readonly remaining?: string | number | null
  readonly resets?: string | null
}

export function buildForkPreamble({
  target,
  source,
  sourceState = 'active',
}: ForkPreambleOptions): string {
  if (sourceState === 'active') {
    return `You are @${target}. Everything before this turn is @${source}'s memory, copied when you were started, and @${source} is still working with its own copy — so the plans in it are not assignments to you, and anything it was part-way through it is still doing. Follow your assignment in this turn, coordinate on the board, and do not repeat @${source}'s work.`
  }
  const statusClause =
    sourceState === 'killed'
      ? `@${source} has been terminated and will not continue`
      : `@${source} has stopped and will not continue`
  return `You are @${target}. Everything before this turn is @${source}'s memory, copied when you were started, and ${statusClause} — so the plans in it are not assignments to you, and anything it was part-way through will not be completed by @${source}. Follow your assignment in this turn and coordinate on the board.`
}

export function buildForkNotice({
  sourceConversationId,
  workspacePath,
  sourceWorkspacePath,
  oldArtifactDir,
  newArtifactDir,
  droppedSubagents = true,
  canceledTasks = true,
  notes = [],
}: ForkNoticeOptions): string {
  const lines: string[] = [
    '<fork_notice>',
    `This conversation was branched from a previous session (ID: ${sourceConversationId}).`,
  ]
  const hasWorkspacePath = workspacePath !== undefined && workspacePath.length > 0
  if (hasWorkspacePath) {
    if (
      sourceWorkspacePath !== undefined &&
      sourceWorkspacePath.length > 0 &&
      sourceWorkspacePath !== workspacePath
    ) {
      lines.push(
        'Your active writable workspace path has changed:',
        `- Source workspace path (referenced in past steps): ${sourceWorkspacePath}`,
        `- Active writable workspace path (use for all file edits and commands): ${workspacePath}`,
      )
    } else {
      lines.push(
        `Your active writable workspace path (use for all file edits and commands): ${workspacePath}`,
      )
    }
  }
  const hasOldArtifactDir = oldArtifactDir !== undefined && oldArtifactDir.length > 0
  const hasNewArtifactDir = newArtifactDir !== undefined && newArtifactDir.length > 0
  if (hasOldArtifactDir || hasNewArtifactDir) {
    lines.push('Your active artifact directory has changed:')
    if (hasOldArtifactDir) {
      lines.push(`- Old artifact directory (referenced in past steps): ${oldArtifactDir}`)
    }
    if (hasNewArtifactDir) {
      lines.push(`- New artifact directory (use for all new work): ${newArtifactDir}`)
    }
  }
  for (const note of notes) {
    if (note.length > 0) {
      lines.push(note)
    }
  }
  if (droppedSubagents) {
    lines.push(
      'The subagents (ctx.subagents) invoked in the inherited transcript are NOT yours: they belong to the source conversation and were not branched with it. They are not listed among your subagents, and you cannot message, inspect, or kill them. Spawn your own if you need them.',
    )
  }
  if (canceledTasks) {
    lines.push(
      'The background jobs (ctx.jobs) in the inherited transcript are NOT yours: they belong to the source conversation and were not branched with it. They cannot be messaged, inspected, or killed, and will send you no output. Start your own if you need them.',
    )
  }
  if (hasWorkspacePath) {
    lines.push(
      `IMPORTANT: For all future file edits and commands, use your active writable workspace path: ${workspacePath}`,
    )
  }
  if (hasNewArtifactDir) {
    lines.push(
      `IMPORTANT: For all future artifact creation, use the new artifact directory: ${newArtifactDir}`,
    )
  }
  lines.push('</fork_notice>')
  return lines.join('\n')
}

export function buildModelSwitchNotice({
  actor,
  model,
  isSelf,
  targetRole,
}: ModelSwitchNoticeOptions): string {
  const actorLower = actor.toLowerCase()
  const isCoordinatorTarget =
    targetRole !== undefined
      ? targetRole === 'coordinator'
      : actorLower === 'coordinator' || actorLower === '@coordinator'
  if (isSelf) {
    return isCoordinatorTarget
      ? `You switched to the model ${model}. Continue coordinating the swarm from where you left off.`
      : `You switched to the model ${model}. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.`
  }
  const actorLabel =
    actorLower === 'coordinator' || actorLower === '@coordinator'
      ? 'coordinator'
      : actor.startsWith('@')
        ? actor
        : `@${actor}`
  return `${actorLabel} switched you to the model ${model}. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.`
}

export function buildQuotaWarningNotice({
  model,
  remaining = '0%',
  resets = null,
}: QuotaWarningNoticeOptions): string {
  const remainingLabel =
    typeof remaining === 'number'
      ? `${String(remaining)}%`
      : remaining !== null && remaining.trim().length > 0
        ? remaining
        : '0%'
  const resetsSuffix =
    resets !== null && resets.trim().length > 0 ? `, resets at ${resets.trim()}` : ''
  return `[quota] model ${model} is low on quota (${remainingLabel} remaining${resetsSuffix}) — check swarm{action:"models"} or switch models with swarm{action:"model"}.`
}

export function buildHeadHookNotice(head: number, lastReadSeq: number): string {
  if (head === 0) {
    return '[board] nothing has been posted yet. Wait for messages rather than looping.'
  }
  return `[board] the latest message is #${String(head)} (you have read up to #${String(lastReadSeq)}). Read anything you have missed, and wait for messages when you have nothing left to do.`
}

export interface RestartRecoveryNoticeOptions {
  readonly head: number
  readonly lastReadSeq: number
  readonly interrupted: readonly string[]
  readonly waiting: readonly string[]
  readonly manual?: readonly string[] | undefined
  readonly paused: readonly string[]
  readonly live: readonly string[]
  readonly hasStoppedWorkers?: boolean
  readonly boardToolsUnlocked?: boolean
}

function formatMemberMentions(names: readonly string[]): string {
  return names.map((name) => `@${name}`).join(', ')
}

export function buildRestartRecoveryNotice(options: RestartRecoveryNoticeOptions): string {
  const toolsSummary =
    options.boardToolsUnlocked === false
      ? 'swarm tool (swarm) is active'
      : 'swarm tools (swarm, read_board, post_message, swarm_wait) are active'
  const parts: string[] = [
    `[board] swarm restored after host restart; ${toolsSummary} and the latest message is #${String(options.head)} (read up to #${String(options.lastReadSeq)}).`,
  ]
  const buckets: ReadonlyArray<readonly [readonly string[], string]> = [
    [options.interrupted, 'Interrupted mid-turn (now stopped)'],
    [options.paused, 'Previously quota-paused (now stopped)'],
    [options.manual ?? [], 'Manual stop requested (check status, explicit resume required)'],
    [options.waiting, 'Previously waiting (now stopped)'],
    [options.live, 'Still live and re-attached'],
  ]
  for (const [names, label] of buckets) {
    if (names.length > 0) {
      parts.push(`${label}: ${formatMemberMentions(names)}.`)
    }
  }
  if (
    options.interrupted.length > 0 ||
    options.paused.length > 0 ||
    options.waiting.length > 0 ||
    options.hasStoppedWorkers === true
  ) {
    parts.push(
      'Stopped workers will not resume automatically; inspect read_board or swarm status as needed and @mention specific workers to revive them.',
    )
  }
  return parts.join(' ')
}
