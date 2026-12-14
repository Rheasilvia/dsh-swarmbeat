import type { ForkSourceState } from './types.ts'

export interface ForkNoticeOptions {
  readonly sourceConversationId: string
  readonly oldArtifactDir: string
  readonly newArtifactDir: string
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
  oldArtifactDir,
  newArtifactDir,
  droppedSubagents = true,
  canceledTasks = true,
  notes = [],
}: ForkNoticeOptions): string {
  const lines: string[] = [
    '<fork_notice>',
    `This conversation was branched from a previous conversation (ID: ${sourceConversationId}).`,
    'Your active artifact directory has changed:',
    `- Old artifact directory (referenced in past steps): ${oldArtifactDir}`,
    `- New artifact directory (use for all new work): ${newArtifactDir}`,
  ]
  for (const note of notes) {
    if (note.length > 0) {
      lines.push(note)
    }
  }
  if (droppedSubagents) {
    lines.push(
      'The subagents invoked in the history above are NOT yours: they belong to the source conversation and were not branched with it. They are not listed among your subagents, and you cannot message, inspect or kill them. Invoke your own if you need them.',
    )
  }
  if (canceledTasks) {
    lines.push(
      'The background tasks in the history above are NOT yours: they belong to the source conversation and were not branched with it. They are marked cancelled here and will send you no output. Start your own if you need them.',
    )
  }
  lines.push(
    'IMPORTANT: For all future file edits, artifact creation, and run_command invocations, you MUST use the new artifact directory. Do not reference the old one.',
    '</fork_notice>',
  )
  return lines.join('\n')
}

export function buildModelSwitchNotice({ actor, model, isSelf }: ModelSwitchNoticeOptions): string {
  if (isSelf) {
    return `You switched to the model ${model}. Continue coordinating the swarm from where you left off.`
  }
  return `${actor} switched you to the model ${model}. If your assignment is unfinished, carry on with it where you left off; otherwise call swarm_wait.`
}
