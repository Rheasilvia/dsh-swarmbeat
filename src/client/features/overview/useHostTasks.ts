import { useEffect, useRef, useState } from 'react'
import { TaskBoardSnapshotSchema, type TaskBoardSnapshot } from '@shared'

export function useBoardTasks(params: {
  readonly swarmId: string
  readonly taskVersion: number | undefined
  readonly streamStatus?: string | undefined
  readonly tasksOverride?: TaskBoardSnapshot | null | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): TaskBoardSnapshot | null {
  const { swarmId, taskVersion, streamStatus, tasksOverride, fetchImpl } = params
  const [fetched, setFetched] = useState<TaskBoardSnapshot | null>(null)
  const [syncTick, setSyncTick] = useState(0)
  const versionRef = useRef(-1)
  const swarmRef = useRef(swarmId)
  const lastRunRef = useRef<{
    swarmId: string
    taskVersion: number | undefined
    syncTick: number
  } | null>(null)

  useEffect(() => {
    if (tasksOverride !== undefined || typeof window === 'undefined') return
    const bump = () => setSyncTick((n) => n + 1)
    const onVis = () => {
      if (document.visibilityState === 'visible') bump()
    }
    window.addEventListener('focus', bump)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('focus', bump)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [tasksOverride])

  useEffect(() => {
    if (swarmRef.current !== swarmId) {
      swarmRef.current = swarmId
      versionRef.current = -1
    }
    if (tasksOverride !== undefined) return
    if (taskVersion === undefined) return
    const prev = lastRunRef.current
    const sameInputs =
      prev !== null &&
      prev.swarmId === swarmId &&
      prev.taskVersion === taskVersion &&
      prev.syncTick === syncTick
    if (sameInputs && streamStatus !== 'live') return
    lastRunRef.current = { swarmId, taskVersion, syncTick }
    const fn = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
    if (fn === undefined) return
    const controller = new AbortController()
    const url = `/api/agy-swarm/tasks?swarmId=${encodeURIComponent(swarmId)}`
    void fn(url, { method: 'GET', cache: 'no-store', signal: controller.signal })
      .then(async (resp) => {
        if (!resp.ok) return
        const raw: unknown = await resp.json()
        const parsed = TaskBoardSnapshotSchema.safeParse(raw)
        if (!parsed.success || parsed.data.swarmId !== swarmId) return
        if (parsed.data.version < versionRef.current) return
        versionRef.current = parsed.data.version
        setFetched(parsed.data)
      })
      .catch(() => undefined)
    return () => controller.abort()
  }, [fetchImpl, streamStatus, swarmId, syncTick, taskVersion, tasksOverride])

  if (tasksOverride !== undefined) return tasksOverride
  return fetched !== null && fetched.swarmId === swarmId ? fetched : null
}
