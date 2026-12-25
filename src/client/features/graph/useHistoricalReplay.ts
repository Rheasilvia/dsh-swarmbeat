import { useEffect, useMemo, useRef, useState } from 'react'
import { reconstructBoardCut, type BoardEventRecord, type ReconstructedBoardCut } from '@shared'

function isBoardEventRecord(value: unknown): value is BoardEventRecord {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r['event_seq'] === 'number' &&
    typeof r['board_seq'] === 'number' &&
    typeof r['type'] === 'string'
  )
}

function parseHistoryPagePayload(raw: unknown) {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null
  return {
    events: r && Array.isArray(r['events']) ? r['events'].filter(isBoardEventRecord) : [],
    hasMore: r?.['hasMore'] === true,
    nextAfterEventSeq: typeof r?.['nextAfterEventSeq'] === 'number' ? r['nextAfterEventSeq'] : 0,
    incomplete: r === null || r['incomplete'] === true,
  }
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
    const base = `/api/agy-swarm/history?swarmId=${encodeURIComponent(swarmId)}&beforeBoardSeq=${String(Math.max(1, targetBoardSeq))}&limit=500`
    void (async () => {
      try {
        const collected: BoardEventRecord[] = []
        let after = 0
        let cutIncomplete = false
        for (let page = 0; page < 25; page += 1) {
          const url = page === 0 ? `${base}&checkpoint=1` : `${base}&afterEventSeq=${String(after)}`
          const res = await fetcher(url, { signal: controller.signal })
          if (!res.ok) throw new Error(`HTTP ${String(res.status)}`)
          const raw: unknown = await res.json()
          if (controller.signal.aborted) return
          const payload = parseHistoryPagePayload(raw)
          collected.push(...payload.events)
          const next = payload.nextAfterEventSeq
          if (!payload.hasMore) {
            cutIncomplete = payload.incomplete
            break
          }
          if (next <= after || page === 24) {
            cutIncomplete = true
            break
          }
          after = next
        }
        setIncomplete(cutIncomplete)
        setCachedEvents((prev) => {
          const baseList = fetchedSwarmRef.current === swarmId ? prev : []
          fetchedSwarmRef.current = swarmId
          const bySeq = new Map<number, BoardEventRecord>()
          for (const ev of baseList) bySeq.set(ev.event_seq, ev)
          for (const ev of collected) bySeq.set(ev.event_seq, ev)
          return [...bySeq.values()].sort((a, b) => a.event_seq - b.event_seq)
        })
      } catch {
        if (!controller.signal.aborted) setIncomplete(true)
      }
    })()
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
