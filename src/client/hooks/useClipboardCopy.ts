import { useCallback, useEffect, useRef, useState } from 'react'

export type ClipboardCopyStatus = 'idle' | 'copied' | 'failed'

export function useClipboardCopy(resetMs = 1600): {
  readonly status: ClipboardCopyStatus
  readonly copy: (text: string) => void
} {
  const [status, setStatus] = useState<ClipboardCopyStatus>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  const copy = useCallback(
    (text: string): void => {
      const finish = (next: ClipboardCopyStatus): void => {
        if (!mountedRef.current) return
        setStatus(next)
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current)
        }
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          if (mountedRef.current) {
            setStatus('idle')
          }
        }, resetMs)
      }
      const clipboard = globalThis.navigator?.clipboard
      if (clipboard === undefined) {
        finish('failed')
        return
      }
      void clipboard.writeText(text).then(
        () => finish('copied'),
        () => finish('failed'),
      )
    },
    [resetMs],
  )

  return { status, copy }
}
