import { useCallback, useEffect, useRef, useState } from 'react'

export type ClipboardCopyStatus = 'idle' | 'copied' | 'failed'

export function useClipboardCopy(resetMs = 1600): {
  readonly status: ClipboardCopyStatus
  readonly copy: (text: string) => void
} {
  const [status, setStatus] = useState<ClipboardCopyStatus>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
      }
    },
    [],
  )

  const copy = useCallback(
    (text: string): void => {
      const finish = (next: ClipboardCopyStatus): void => {
        setStatus(next)
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current)
        }
        timerRef.current = setTimeout(() => setStatus('idle'), resetMs)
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
