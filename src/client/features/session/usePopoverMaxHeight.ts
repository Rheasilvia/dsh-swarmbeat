import { useLayoutEffect, useState, type RefObject } from 'react'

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
