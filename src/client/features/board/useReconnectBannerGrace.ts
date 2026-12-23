import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { BoardSyncState } from '@client/state/board-sync'

export const RECONNECT_BANNER_GRACE_MS = 2_000

export function useReconnectBannerGrace(reconnecting: boolean, resetKey: string): boolean {
  const [shownForKey, setShownForKey] = useState<string | null>(null)
  const [prevActive, setPrevActive] = useState<{
    readonly reconnecting: boolean
    readonly resetKey: string
  }>({
    reconnecting,
    resetKey,
  })

  if (prevActive.reconnecting !== reconnecting || prevActive.resetKey !== resetKey) {
    setPrevActive({ reconnecting, resetKey })
    if (shownForKey !== null) {
      setShownForKey(null)
    }
  }

  useEffect(() => {
    if (!reconnecting) return undefined
    const timer = setTimeout(() => {
      setShownForKey(resetKey)
    }, RECONNECT_BANNER_GRACE_MS)
    return () => {
      clearTimeout(timer)
    }
  }, [reconnecting, resetKey])

  return reconnecting && shownForKey === resetKey
}

export function useSyncBannerText(
  syncState: Extract<BoardSyncState, { readonly status: 'ready' }>,
  swarmId: string,
  t: Translate<SwarmLocaleKey>,
): string | null {
  const hasTerminalStatus = syncState.stream.terminalStatus !== undefined
  const hasImmediateIssue =
    syncState.stream.degraded || syncState.refreshError !== undefined || hasTerminalStatus
  const showReconnecting = useReconnectBannerGrace(
    syncState.stream.status === 'reconnecting' && !hasImmediateIssue,
    swarmId,
  )
  if (!hasImmediateIssue && !showReconnecting) return null
  if (syncState.refreshError !== undefined) return syncState.refreshError.message
  if (hasTerminalStatus) return `HTTP ${String(syncState.stream.terminalStatus)}`
  return syncState.stream.degraded ? t('board.sync.degraded') : t('board.sync.reconnecting')
}
