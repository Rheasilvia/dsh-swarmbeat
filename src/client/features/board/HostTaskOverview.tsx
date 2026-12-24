import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useMemo, useState } from 'react'
import {
  computeTaskProgressSummary,
  type DecoratedBoardMessage,
  type SwarmMemberView,
  type TaskBoardSnapshot,
  type TaskRecord,
  type TaskState,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/member-display'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import p from '@client/components/primitives.module.css'
import css from './HostTaskOverview.module.css'
import oc from './SwarmOverviewPane.module.css'

export interface HostTaskOverviewProps {
  readonly tasks: TaskBoardSnapshot
  readonly t: Translate<SwarmLocaleKey>
  readonly knownSeqs: ReadonlySet<number>
  readonly onJumpSeq: (seq: number) => void
  readonly members?: readonly SwarmMemberView[] | undefined
  readonly messages?: readonly DecoratedBoardMessage[] | undefined
  readonly onFocusThread?: ((threadId: string) => void) | undefined
}

const ORDERED: readonly TaskState[] = ['blocked', 'waiting', 'review', 'in_progress', 'todo']
const SEG_STATES: readonly TaskState[] = ['done', 'review', 'in_progress', 'waiting', 'blocked']

type Counts = Record<TaskState, number>
type Bucket = {
  id: string
  title: string
  goal: string | undefined
  pending: TaskRecord[]
  done: TaskRecord[]
  counts: Counts
}

function buildBuckets(tasks: TaskBoardSnapshot): Bucket[] {
  const meta = new Map(tasks.threads.map((th) => [th.id, th]))
  const map = new Map<string, TaskRecord[]>()
  for (const th of tasks.threads) map.set(th.id, [])
  for (const task of tasks.tasks) {
    const list = map.get(task.thread_id)
    if (list) list.push(task)
    else map.set(task.thread_id, [task])
  }
  const out: Bucket[] = []
  for (const [id, list] of map) {
    if (list.length === 0) continue
    const counts: Counts = { todo: 0, in_progress: 0, waiting: 0, review: 0, done: 0, blocked: 0 }
    const pending: TaskRecord[] = []
    const done: TaskRecord[] = []
    for (const task of list) {
      counts[task.state] += 1
      ;(task.state === 'done' ? done : pending).push(task)
    }
    const info = meta.get(id)
    out.push({ id, title: info?.title ?? id, goal: info?.goal, pending, done, counts })
  }
  return out
}

function Actor({
  label,
  name,
  map,
}: {
  readonly label: string
  readonly name: string | null
  readonly map: ReadonlyMap<string, SwarmMemberView>
}) {
  const m = name !== null ? map.get(name.toLowerCase()) : undefined
  return (
    <span className={p['inlineRow']} style={{ gap: 4 }}>
      <span>{`${label}:`}</span>
      {m !== undefined ? (
        <MemberAvatar
          memberRole={resolveMemberDisplayRole(m)}
          name={m.name}
          size={16}
          killed={m.killed}
        />
      ) : null}
      <span>{name !== null ? `@${name}` : '—'}</span>
    </span>
  )
}

function SegBar({
  counts,
  total,
  mini,
}: {
  readonly counts: Readonly<Counts>
  readonly total: number
  readonly mini: boolean
}) {
  if (total <= 0) return null
  return (
    <div className={mini ? css['miniBar'] : css['barTrack']} aria-hidden="true">
      {SEG_STATES.map((st) =>
        counts[st] > 0 ? (
          <span
            key={st}
            className={css['barSeg']}
            data-seg={st}
            style={{ width: `${String((counts[st] / total) * 100)}%` }}
          />
        ) : null,
      )}
    </div>
  )
}

export function HostTaskOverview({
  tasks,
  t,
  knownSeqs,
  onJumpSeq,
  members,
  messages,
  onFocusThread,
}: HostTaskOverviewProps) {
  const [toggles, setToggles] = useState<Readonly<Record<string, boolean>>>({})
  const [doneToggles, setDoneToggles] = useState<Readonly<Record<string, boolean>>>({})
  const summary = useMemo(() => computeTaskProgressSummary(tasks), [tasks])
  const buckets = useMemo(() => buildBuckets(tasks), [tasks])
  const membersMap = useMemo(
    () => new Map((members ?? []).map((m) => [m.name.toLowerCase(), m])),
    [members],
  )
  const postCounts = useMemo(() => {
    const map = new Map<string, number>()
    for (const msg of messages ?? []) {
      if (msg.thread_id !== undefined) map.set(msg.thread_id, (map.get(msg.thread_id) ?? 0) + 1)
    }
    return map
  }, [messages])

  const pillCls = cx(p['pill'], oc['statePill'])
  const btnCls = cx(p['pill'], p['shrink0'], p['tabular'], p['focusRing'], oc['subCardActionBtn'])
  const totalCounts: Counts = {
    done: summary.done,
    waiting: summary.waiting,
    review: summary.review,
    blocked: summary.blocked,
    in_progress: summary.inProgress,
    todo: summary.todo,
  }

  const renderRow = (task: TaskRecord) => {
    const w = task.waiting
    const provider =
      w === null
        ? null
        : w.provider_type === 'member'
          ? w.provider_id
            ? `@${w.provider_id}`
            : t('tasks.provider.unknown')
          : t(`tasks.provider.${w.provider_type}`)
    const seq = task.brief_seq !== null && knownSeqs.has(task.brief_seq) ? task.brief_seq : null
    return (
      <div key={task.id} className={cx(p['col'], css['row'])}>
        <div className={cx(p['rowWrap'], css['rowTop'])}>
          <span className={css['taskTitle']}>{task.title}</span>
          <span className={pillCls} data-state={task.state}>
            {t(`tasks.state.${task.state}`)}
          </span>
        </div>
        <div className={cx(p['rowWrap'], p['tabular'], css['meta'])}>
          <Actor label={t('tasks.owner')} name={task.owner} map={membersMap} />
          {task.reviewer_id !== null ? (
            <Actor label={t('tasks.reviewer')} name={task.reviewer_id} map={membersMap} />
          ) : null}
          {provider !== null ? (
            <span>{`${t('tasks.waitingOn')}: ${provider} (${w!.reason})`}</span>
          ) : null}
          {task.state === 'done' && task.accepted_submission_id !== null ? (
            <span>{`${t('tasks.verified')}: ${task.accepted_submission_id}`}</span>
          ) : null}
          {seq !== null ? (
            <button type="button" className={btnCls} onClick={() => onJumpSeq(seq)}>
              {`#${String(seq)}`}
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <section
      className={cx(p['col'], p['minW0'], oc['overviewCard'], oc['overviewStack'])}
      data-testid="host-task-overview"
      aria-label={t('tasks.hostTitle')}
    >
      <div className={cx(p['rowWrap'], oc['overviewHeader'])}>
        <h3 className={css['title']}>{tasks.goal?.title ?? t('tasks.hostTitle')}</h3>
        <span className={pillCls} data-state="active">
          {t('tasks.hostBadge')}
        </span>
      </div>
      <div className={cx(p['rowWrap'], p['tabular'], css['metrics'])}>
        <span className={css['percent']}>
          {summary.percentComplete !== null ? `${String(summary.percentComplete)}%` : '—'}
        </span>
        <span>{`${String(summary.done)}/${String(summary.total)}`}</span>
        {ORDERED.map((st) =>
          totalCounts[st] > 0 ? (
            <span key={st} className={pillCls} data-state={st}>
              {`${t(`tasks.state.${st}`)} ${String(totalCounts[st])}`}
            </span>
          ) : null,
        )}
      </div>
      <SegBar counts={totalCounts} total={summary.total} mini={false} />
      {buckets.length > 0 ? (
        <div className={cx(p['col'], oc['overviewSection'])}>
          {buckets.map((b) => {
            const total = b.pending.length + b.done.length
            const allDone = b.pending.length === 0
            const open = toggles[b.id] ?? !allDone
            const doneOpen = doneToggles[b.id] ?? false
            const status: TaskState = allDone
              ? 'done'
              : (ORDERED.find((st) => b.counts[st] > 0) ?? 'todo')
            const posts = postCounts.get(b.id) ?? 0
            return (
              <div key={b.id} className={cx(p['col'], css['threadCard'])}>
                <div className={cx(p['row'], css['threadHead'])}>
                  <button
                    type="button"
                    aria-expanded={open}
                    className={cx(p['row'], p['grow'], p['focusRing'], css['threadToggle'])}
                    onClick={() => setToggles((prev) => ({ ...prev, [b.id]: !open }))}
                  >
                    <span className={css['chev']} aria-hidden="true">
                      {open ? '▾' : '▸'}
                    </span>
                    <span className={cx(p['col'], p['grow'])}>
                      <span className={cx(p['ellipsis'], css['threadTitle'])}>{b.title}</span>
                      {b.goal ? (
                        <span className={cx(p['ellipsis'], css['threadGoal'])}>{b.goal}</span>
                      ) : null}
                    </span>
                    <SegBar counts={b.counts} total={total} mini />
                    <span className={cx(p['tabular'], css['threadCount'])}>
                      {`${String(b.counts.done)}/${String(total)}`}
                    </span>
                    <span className={pillCls} data-state={status}>
                      {t(`tasks.state.${status}`)}
                    </span>
                  </button>
                  {onFocusThread !== undefined && posts > 0 ? (
                    <button type="button" className={btnCls} onClick={() => onFocusThread(b.id)}>
                      {t('tasks.viewPosts').replace('{count}', String(posts))}
                    </button>
                  ) : null}
                </div>
                {open ? (
                  <div className={cx(p['col'], css['pad'])}>
                    {b.pending.map(renderRow)}
                    {allDone ? (
                      b.done.map(renderRow)
                    ) : b.done.length > 0 ? (
                      <>
                        <button
                          type="button"
                          aria-expanded={doneOpen}
                          className={btnCls}
                          style={{ alignSelf: 'flex-start' }}
                          onClick={() => setDoneToggles((prev) => ({ ...prev, [b.id]: !doneOpen }))}
                        >
                          {`${t('tasks.completedGroup')} (${String(b.done.length)})`}
                        </button>
                        {doneOpen ? b.done.map(renderRow) : null}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}
