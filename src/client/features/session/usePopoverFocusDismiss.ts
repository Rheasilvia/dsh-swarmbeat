import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

function resolvePreviousFocusTarget(popoverEl: HTMLElement | null): HTMLElement | null {
  const active = document.activeElement
  if (
    active instanceof HTMLElement &&
    active !== document.body &&
    active !== document.documentElement &&
    popoverEl?.contains(active) !== true
  ) {
    const editableAncestor = active.closest('[contenteditable="true"], [contenteditable=""]')
    return editableAncestor instanceof HTMLElement ? editableAncestor : active
  }
  const card = popoverEl?.closest('[data-composer-card]')
  if (card instanceof HTMLElement) {
    const editable = card.querySelector('[contenteditable="true"], [contenteditable=""], textarea')
    if (editable instanceof HTMLElement) return editable
  }
  return null
}

export interface UsePopoverFocusDismissOptions {
  readonly openSeq: number
  readonly dialogRef: RefObject<HTMLDialogElement | null>
  readonly initialControlRef: RefObject<HTMLButtonElement | null>
  readonly fallbackControlRef: RefObject<HTMLButtonElement | null>
  readonly onClose: () => void
}

export function usePopoverFocusDismiss({
  openSeq,
  dialogRef,
  initialControlRef,
  fallbackControlRef,
  onClose,
}: UsePopoverFocusDismissOptions) {
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const focusRestoredRef = useRef(false)
  const onCloseRef = useRef(onClose)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useLayoutEffect(() => {
    focusRestoredRef.current = false
    if (previousFocusRef.current === null || !previousFocusRef.current.isConnected) {
      previousFocusRef.current = resolvePreviousFocusTarget(dialogRef.current)
    }
    const target =
      initialControlRef.current !== null && !initialControlRef.current.disabled
        ? initialControlRef.current
        : fallbackControlRef.current !== null && !fallbackControlRef.current.disabled
          ? fallbackControlRef.current
          : dialogRef.current
    target?.focus()
  }, [openSeq, dialogRef, initialControlRef, fallbackControlRef])

  useEffect(() => {
    let cleanupPostClick: (() => void) | null = null
    const onPointerDown = (event: PointerEvent): void => {
      const dialog = dialogRef.current
      if (dialog === null) return
      if (!(event.target instanceof Node) || dialog.contains(event.target)) return
      const focusWasInside = dialog.contains(document.activeElement)
      cleanupPostClick?.()
      cleanupPostClick = null
      if (focusWasInside) {
        const previous = previousFocusRef.current
        if (previous !== null && previous.isConnected && !focusRestoredRef.current) {
          focusRestoredRef.current = true
          previous.focus()
        }
        const restoreIfBodyFocused = (): void => {
          if (
            previous !== null &&
            previous.isConnected &&
            (document.activeElement === document.body || document.activeElement === null)
          ) {
            previous.focus()
          }
        }
        const onPostClick = (): void => {
          cleanupPostClick?.()
          cleanupPostClick = null
          restoreIfBodyFocused()
        }
        const timerId = window.setTimeout(() => {
          cleanupPostClick?.()
          cleanupPostClick = null
        }, 0)
        document.addEventListener('click', onPostClick, true)
        document.addEventListener('pointercancel', onPostClick, true)
        cleanupPostClick = () => {
          window.clearTimeout(timerId)
          document.removeEventListener('click', onPostClick, true)
          document.removeEventListener('pointercancel', onPostClick, true)
        }
      }
      onCloseRef.current()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [dialogRef])

  return {
    dismissWithFocusRestore: () => {
      if (!focusRestoredRef.current) {
        const previous = previousFocusRef.current
        if (previous !== null && previous.isConnected) {
          focusRestoredRef.current = true
          previous.focus()
        }
      }
      onCloseRef.current()
    },
  }
}
