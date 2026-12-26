import { useMemo, useSyncExternalStore } from 'react'
import {
  formatTurnDurationParts,
  type TurnDurationUnits,
} from '@client/features/chat/turn/presentation'

const WAITING_DURATION_UNITS: TurnDurationUnits = {
  hour: 'h ',
  minute: 'm ',
  second: 's',
}

const WAITING_TICK_INTERVAL_MS = 1_000

interface ElapsedClockStore {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => string | null
}

const INACTIVE_CLOCK_STORE: ElapsedClockStore = {
  subscribe: () => () => {},
  getSnapshot: () => null,
}

function getServerSnapshot(): null {
  return null
}

function formatWaitingElapsed(startedAtMs: number, nowMs: number): string {
  return formatTurnDurationParts(nowMs - startedAtMs, WAITING_DURATION_UNITS)
    .map((part) => part.text)
    .join('')
}

function createElapsedClockStore(startedAtMs: number): ElapsedClockStore {
  let current: string | null = null
  return {
    subscribe: (listener) => {
      const refresh = (): void => {
        const next = formatWaitingElapsed(startedAtMs, Date.now())
        if (next !== current) {
          current = next
          listener()
        }
      }
      refresh()
      const timer = globalThis.setInterval(refresh, WAITING_TICK_INTERVAL_MS)
      return () => {
        globalThis.clearInterval(timer)
      }
    },
    getSnapshot: () => {
      if (current === null) {
        current = formatWaitingElapsed(startedAtMs, Date.now())
      }
      return current
    },
  }
}

export function useWaitingElapsed(startedAtMs: number | undefined): string | null {
  const store = useMemo(
    () =>
      startedAtMs === undefined || !Number.isFinite(startedAtMs)
        ? INACTIVE_CLOCK_STORE
        : createElapsedClockStore(startedAtMs),
    [startedAtMs],
  )
  return useSyncExternalStore(store.subscribe, store.getSnapshot, getServerSnapshot)
}
