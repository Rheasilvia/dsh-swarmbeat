import { useEffect, useMemo, useRef, useState } from 'react'
import { reconstructBoardCut, type BoardEventRecord, type ReconstructedBoardCut } from '@shared'

interface HistoryPagePayload {
  readonly events?: readonly BoardEventRecord[]
  readonly incomplete?: boolean
}

export interface UseHistoricalReplayOptions {
  readonly swarmId: string | null
  readonly isLive: boolean
  readonly targetBoardSeq: number
  readonly eventsOverride?: readonly BoardEventRecord[] | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export function useHistoricalReplay({
  swarmId,
  isLive,
  targetBoardSeq,
  eventsOverride,
  fetchImpl,
}: UseHistoricalReplayOptions): ReconstructedBoardCut | null {
  const [cachedEvents, setCachedEvents] = useState<readonly BoardEventRecord[]>([])
  const [incomplete, setIncomplete] = useState(false)
  const fetchedSwarmRef = useRef<string | null>(null)

  useEffect(() => {
    if (isLive || eventsOverride !== undefined || swarmId === null) return
    const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null)
    if (fetcher === null) return
    const controller = new AbortController()
    const url = `/api/agy-swarm/history?swarmId=${encodeURIComponent(swarmId)}&beforeBoardSeq=${String(Math.max(1, targetBoardSeq))}&limit=500&checkpoint=1`
    fetcher(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
        return (await res.json()) as HistoryPagePayload
      })
      .then((payload) => {
        if (controller.signal.aborted) return
        const next: readonly BoardEventRecord[] = Array.isArray(payload.events)
          ? (payload.events as readonly BoardEventRecord[])
          : []
        setIncomplete(payload.incomplete === true)
        setCachedEvents((prev) => {
          const base = fetchedSwarmRef.current === swarmId ? prev : []
          fetchedSwarmRef.current = swarmId
          const bySeq = new Map<number, BoardEventRecord>()
          for (const ev of base) bySeq.set(ev.event_seq, ev)
          for (const ev of next) bySeq.set(ev.event_seq, ev)
          return [...bySeq.values()].sort((a, b) => a.event_seq - b.event_seq)
        })
      })
      .catch(() => {
        if (!controller.signal.aborted) setIncomplete(true)
      })
    return () => controller.abort()
  }, [eventsOverride, fetchImpl, isLive, swarmId, targetBoardSeq])

  const events = eventsOverride ?? cachedEvents

  return useMemo(() => {
    if (isLive) return null
    return reconstructBoardCut(events, {
      targetBoardSeq,
      sourceIncomplete: eventsOverride === undefined ? incomplete : false,
    })
  }, [events, eventsOverride, incomplete, isLive, targetBoardSeq])
}
