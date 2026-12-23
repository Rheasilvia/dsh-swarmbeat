import type { TaskBoardSnapshot, TaskRecord } from './tasks.ts'

export interface ThreadTaskSummary {
  readonly id: string
  readonly title: string
  readonly total: number
  readonly done: number
  readonly waiting: number
  readonly review: number
  readonly blocked: number
  readonly inProgress: number
  readonly todo: number
  readonly percentComplete: number | null
}

export interface TaskProgressSummary {
  readonly total: number
  readonly done: number
  readonly waiting: number
  readonly review: number
  readonly blocked: number
  readonly inProgress: number
  readonly todo: number
  readonly percentComplete: number | null
  readonly pendingTasks: readonly TaskRecord[]
  readonly doneTasks: readonly TaskRecord[]
  readonly threads: readonly ThreadTaskSummary[]
}

function roundPercent(done: number, total: number): number | null {
  if (total <= 0) return null
  return Math.round((done / total) * 1000) / 10
}

export function computeTaskProgressSummary(
  snapshot: TaskBoardSnapshot | null | undefined,
): TaskProgressSummary {
  const tasks = snapshot?.tasks ?? []
  const threads = snapshot?.threads ?? []
  let done = 0
  let waiting = 0
  let review = 0
  let blocked = 0
  let inProgress = 0
  let todo = 0
  const pendingTasks: TaskRecord[] = []
  const doneTasks: TaskRecord[] = []

  for (const task of tasks) {
    if (task.state === 'done') {
      done += 1
      doneTasks.push(task)
    } else {
      pendingTasks.push(task)
      if (task.state === 'waiting') waiting += 1
      else if (task.state === 'review') review += 1
      else if (task.state === 'blocked') blocked += 1
      else if (task.state === 'in_progress') inProgress += 1
      else todo += 1
    }
  }

  const threadSummaries: ThreadTaskSummary[] = threads.map((th) => {
    const bucket = tasks.filter((t) => t.thread_id === th.id)
    const thDone = bucket.filter((t) => t.state === 'done').length
    return {
      id: th.id,
      title: th.title,
      total: bucket.length,
      done: thDone,
      waiting: bucket.filter((t) => t.state === 'waiting').length,
      review: bucket.filter((t) => t.state === 'review').length,
      blocked: bucket.filter((t) => t.state === 'blocked').length,
      inProgress: bucket.filter((t) => t.state === 'in_progress').length,
      todo: bucket.filter((t) => t.state === 'todo').length,
      percentComplete: roundPercent(thDone, bucket.length),
    }
  })

  return {
    total: tasks.length,
    done,
    waiting,
    review,
    blocked,
    inProgress,
    todo,
    percentComplete: roundPercent(done, tasks.length),
    pendingTasks,
    doneTasks,
    threads: threadSummaries,
  }
}
