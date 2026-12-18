import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export interface UseStageTabStripOptions {
  readonly activeId: string | null
  readonly tabCount: number
  readonly tabRefs: RefObject<Record<string, HTMLButtonElement | null>>
}

interface TabStripOverflow {
  readonly left: boolean
  readonly right: boolean
}

export interface UseStageTabStripResult {
  readonly listRef: RefObject<HTMLDivElement | null>
  readonly canScrollLeft: boolean
  readonly canScrollRight: boolean
  readonly scrollStep: (direction: -1 | 1) => void
}

const INITIAL_OVERFLOW: TabStripOverflow = { left: false, right: false }
const SCROLL_TOLERANCE_PX = 2

function preferredScrollBehavior(): ScrollBehavior {
  return typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth'
}

export function resolveRovingIndex(
  key: string,
  index: number,
  count: number,
  axis: 'horizontal' | 'vertical',
): number | null {
  const nextKey = axis === 'horizontal' ? 'ArrowRight' : 'ArrowDown'
  const prevKey = axis === 'horizontal' ? 'ArrowLeft' : 'ArrowUp'
  if (key === nextKey) return (index + 1) % count
  if (key === prevKey) return (index - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

export function clampSwitcherMenuPosition(
  menuEl: HTMLElement | null,
  triggerEl: HTMLElement | null,
): void {
  if (menuEl === null || triggerEl === null) return
  const host = menuEl.closest(
    '[data-testid="swarm-stage-pip-window"], [data-testid="swarm-stage-pane"]',
  )
  if (host === null) return
  const hostRect = host.getBoundingClientRect()
  const triggerRect = triggerEl.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0 || triggerRect.width <= 0) return
  const availW = Math.max(160, Math.round(hostRect.width - 16))
  const availH = Math.max(100, Math.round(hostRect.bottom - triggerRect.bottom - 12))
  menuEl.style.maxWidth = `${String(Math.min(340, availW))}px`
  menuEl.style.maxHeight = `${String(Math.min(260, availH))}px`
  menuEl.style.right = '0px'
  const menuRect = menuEl.getBoundingClientRect()
  if (menuRect.left < hostRect.left + 8) {
    const shift = Math.min(hostRect.right - 8 - menuRect.right, hostRect.left + 8 - menuRect.left)
    if (shift > 0) {
      menuEl.style.right = `${String(-Math.round(shift))}px`
    }
  }
}

export function useStageTabStrip({
  activeId,
  tabCount,
  tabRefs,
}: UseStageTabStripOptions): UseStageTabStripResult {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [overflow, setOverflow] = useState<TabStripOverflow>(INITIAL_OVERFLOW)

  const syncOverflow = useCallback((): void => {
    const el = listRef.current
    if (el === null) {
      setOverflow((prev) => (prev.left || prev.right ? INITIAL_OVERFLOW : prev))
      return
    }
    const left = el.scrollLeft > SCROLL_TOLERANCE_PX
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - SCROLL_TOLERANCE_PX
    setOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])

  useEffect(() => {
    const el = listRef.current
    if (el === null) {
      syncOverflow()
      return undefined
    }
    syncOverflow()
    const onScroll = (): void => syncOverflow()
    const onWheel = (event: WheelEvent): void => {
      if (el.scrollWidth <= el.clientWidth) return
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) return
      const canMoveLeft = event.deltaY < 0 && el.scrollLeft > 0
      const canMoveRight = event.deltaY > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1
      if (!canMoveLeft && !canMoveRight) return
      event.preventDefault()
      el.scrollLeft += event.deltaY
      syncOverflow()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: false })
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => syncOverflow())
    observer?.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      observer?.disconnect()
    }
  }, [syncOverflow, tabCount])

  useEffect(() => {
    if (activeId === null) return
    const target = tabRefs.current[activeId]
    target?.scrollIntoView?.({
      block: 'nearest',
      inline: 'nearest',
      behavior: preferredScrollBehavior(),
    })
    syncOverflow()
  }, [activeId, syncOverflow, tabCount, tabRefs])

  const scrollStep = useCallback(
    (direction: -1 | 1): void => {
      const el = listRef.current
      if (el === null) return
      const step = direction * Math.max(120, Math.round(el.clientWidth * 0.65))
      if (typeof el.scrollBy === 'function') {
        el.scrollBy({ left: step, behavior: preferredScrollBehavior() })
      } else {
        el.scrollLeft += step
      }
      syncOverflow()
    },
    [syncOverflow],
  )

  return {
    listRef,
    canScrollLeft: overflow.left,
    canScrollRight: overflow.right,
    scrollStep,
  }
}
