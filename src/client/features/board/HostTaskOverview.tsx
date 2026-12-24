import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import { computeTaskProgressSummary, type TaskBoardSnapshot, type TaskRecord } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './HostTaskOverview.module.css'

export interface HostTaskOverviewProps {
  readonly tasks: TaskBoardSnapshot
  readonly t: Translate<SwarmLocaleKey>
  readonly knownSeqs: ReadonlySet<number>
  readonly onJumpSeq: (seq: number) => void
}

function renderTaskRow(
  task: TaskRecord,
  t: Translate<SwarmLocaleKey>,
  knownSeqs: ReadonlySet<number>,
  onJumpSeq: (seq: number) => void,
) {
  const providerLabel =
    task.waiting === null
      ? null
      : task.waiting.provider_type === 'member' && task.waiting.provider_id
        ? `@${task.waiting.provider_id}`
        : task.waiting.provider_type
  const jumpTarget =
    task.brief_seq !== null && knownSeqs.has(task.brief_seq) ? task.brief_seq : null

  return (
    <div key={task.id} className={cx(primitives['col'], css['row'])}>
      <div className={cx(primitives['rowWrap'], css['rowTop'])}>
        <span className={css['taskTitle']}>{task.title}</span>
        <span className={cx(primitives['pill'], css['statePill'])} data-state={task.state}>
          {t(`tasks.state.${task.state}` as SwarmLocaleKey)}
        </span>
      </div>
      <div className={cx(primitives['rowWrap'], primitives['tabular'], css['meta'])}>
        <span>{`${t('tasks.owner')}: ${task.owner !== null ? `@${task.owner}` : '—'}`}</span>
        {task.reviewer_id !== null ? (
          <span>{`${t('tasks.reviewer')}: @${task.reviewer_id}`}</span>
        ) : null}
        {providerLabel !== null ? (
          <span>{`${t('tasks.waitingOn')}: ${providerLabel} (${task.waiting!.reason})`}</span>
        ) : null}
        {task.state === 'done' && task.accepted_submission_id !== null ? (
          <span>{`${t('tasks.verified')}: ${task.accepted_submission_id}`}</span>
        ) : null}
        {jumpTarget !== null ? (
          <button
            type="button"
            className={cx(primitives['pill'], primitives['focusRing'], css['doneToggle'])}
            onClick={() => onJumpSeq(jumpTarget)}
          >
            {`#${String(jumpTarget)}`}
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function HostTaskOverview({ tasks, t, knownSeqs, onJumpSeq }: HostTaskOverviewProps) {
  const [doneExpanded, setDoneExpanded] = useState(false)
  const summary = computeTaskProgressSummary(tasks)
  const pct = summary.percentComplete
  const pctLabel = pct !== null ? `${String(pct)}%` : '—'

  return (
    <section
      className={cx(primitives['col'], primitives['minW0'], css['card'])}
      data-testid="host-task-overview"
      aria-label={t('tasks.hostTitle')}
    >
      <div className={cx(primitives['rowWrap'], css['header'])}>
        <h3 className={css['title']}>{tasks.goal?.title ?? t('tasks.hostTitle')}</h3>
        <span className={cx(primitives['pill'], css['badgeHost'])}>{t('tasks.hostBadge')}</span>
      </div>
      <div className={cx(primitives['rowWrap'], primitives['tabular'], css['metrics'])}>
        <span className={css['percent']}>{pctLabel}</span>
        <span>{`${String(summary.done)}/${String(summary.total)}`}</span>
        <span>{`${t('tasks.state.waiting')}: ${String(summary.waiting)}`}</span>
        <span>{`${t('tasks.state.review')}: ${String(summary.review)}`}</span>
        <span>{`${t('tasks.state.in_progress')}: ${String(summary.inProgress)}`}</span>
      </div>
      <div className={css['barTrack']} aria-hidden="true">
        <div className={css['barFill']} style={{ width: `${String(pct ?? 0)}%` }} />
      </div>
      {summary.pendingTasks.length > 0 ? (
        <div className={cx(primitives['col'], css['list'])}>
          {summary.pendingTasks.map((task) => renderTaskRow(task, t, knownSeqs, onJumpSeq))}
        </div>
      ) : null}
      {summary.doneTasks.length > 0 ? (
        <div className={cx(primitives['col'], css['list'])}>
          <button
            type="button"
            aria-expanded={doneExpanded}
            className={cx(primitives['pill'], primitives['focusRing'], css['doneToggle'])}
            onClick={() => setDoneExpanded((prev) => !prev)}
          >
            {`${t('tasks.completedGroup')} (${String(summary.doneTasks.length)})`}
          </button>
          {doneExpanded
            ? summary.doneTasks.map((task) => renderTaskRow(task, t, knownSeqs, onJumpSeq))
            : null}
        </div>
      ) : null}
    </section>
  )
}
