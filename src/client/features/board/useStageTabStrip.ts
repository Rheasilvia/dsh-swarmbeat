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
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    syncOverflow()
  }, [activeId, syncOverflow, tabCount, tabRefs])

  const scrollStep = useCallback(
    (direction: -1 | 1): void => {
      const el = listRef.current
      if (el === null) return
      const step = direction * Math.max(120, Math.round(el.clientWidth * 0.65))
      if (typeof el.scrollBy === 'function') {
        el.scrollBy({ left: step, behavior: 'smooth' })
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
