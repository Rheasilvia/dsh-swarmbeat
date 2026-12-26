import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

function resolveComposerFallback(popoverEl: HTMLElement | null): HTMLElement | null {
  const card = popoverEl?.closest('[data-composer-card]')
  if (!(card instanceof HTMLElement)) return null
  const editable = card.querySelector(
    '[contenteditable="true"], [contenteditable=""], textarea, [data-composer-input]',
  )
  return editable instanceof HTMLElement ? editable : null
}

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
  return resolveComposerFallback(popoverEl)
}

function focusElementWithoutScroll(target: HTMLElement): void {
  target.focus({ preventScroll: true })
}

function resolveRestoreTarget(
  saved: HTMLElement | null,
  popoverEl: HTMLElement | null,
): HTMLElement | null {
  return saved !== null && saved.isConnected ? saved : resolveComposerFallback(popoverEl)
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
    if (target !== null) focusElementWithoutScroll(target)
  }, [openSeq, dialogRef, initialControlRef, fallbackControlRef])

  const restorePreviousFocus = useCallback((): HTMLElement | null => {
    if (focusRestoredRef.current) return null
    const previous = resolveRestoreTarget(previousFocusRef.current, dialogRef.current)
    if (previous !== null && previous.isConnected) {
      focusRestoredRef.current = true
      focusElementWithoutScroll(previous)
    }
    return previous
  }, [dialogRef])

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
        const previous = restorePreviousFocus()
        const restoreIfBodyFocused = (): void => {
          if (
            previous !== null &&
            previous.isConnected &&
            (document.activeElement === document.body || document.activeElement === null)
          ) {
            focusElementWithoutScroll(previous)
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
  }, [dialogRef, restorePreviousFocus])

  return {
    dismissWithFocusRestore: () => {
      restorePreviousFocus()
      onCloseRef.current()
    },
  }
}

const POPOVER_MAX_HEIGHT_PX = 400
const POPOVER_TOP_MARGIN_PX = 84
const FRAME_CLEARANCE_GAP_PX = 20

function resolveTopMargin(): number {
  const root = document.documentElement
  const clearance = Number.parseFloat(
    getComputedStyle(root).getPropertyValue('--dsh-frame-top-clearance'),
  )
  if (Number.isNaN(clearance)) return POPOVER_TOP_MARGIN_PX
  const frameInset = (root.hasAttribute('data-fullscreen') ? 0 : clearance) + FRAME_CLEARANCE_GAP_PX
  return Math.max(POPOVER_TOP_MARGIN_PX, frameInset)
}

function measurePopoverMaxHeight(element: HTMLElement): number | undefined {
  const rect = element.getBoundingClientRect()
  if (rect.bottom <= 0 && rect.height <= 0) return undefined
  const available = Math.floor(rect.bottom - resolveTopMargin())
  return Math.min(POPOVER_MAX_HEIGHT_PX, Math.max(0, available))
}

export function usePopoverMaxHeight(
  dialogRef: RefObject<HTMLDialogElement | null>,
  remeasureKey: unknown,
): number | undefined {
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (dialog === null) return
    const fit = (): void => {
      const next = measurePopoverMaxHeight(dialog)
      setMaxHeight((prev) => (prev === next ? prev : next))
    }
    fit()
    window.addEventListener('resize', fit)
    window.addEventListener('scroll', fit, true)
    const anchor = dialog.offsetParent
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function' && anchor instanceof Element) {
      observer = new ResizeObserver(fit)
      observer.observe(anchor)
    }
    return () => {
      window.removeEventListener('resize', fit)
      window.removeEventListener('scroll', fit, true)
      observer?.disconnect()
    }
  }, [dialogRef, remeasureKey])

  return maxHeight
}
