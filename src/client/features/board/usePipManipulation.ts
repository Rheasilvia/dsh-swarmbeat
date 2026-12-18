import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { capturePointer } from '@client/domain/canvas-viewport'
import type { StagePipGeometry, UiPreferencesStore } from '@client/state/preferences'
import {
  applyPipCssVars,
  computePipDragGeometry,
  computePipResizeGeometry,
  formatPipZoomPercent,
  NARROW_PANE_BREAKPOINT,
  stepPipZoom,
  type PipContainerBounds,
  type PipDragStart,
  type PipResizeStart,
} from './pip-geometry.ts'

type PointerSession =
  | {
      readonly mode: 'drag'
      readonly pointerId: number
      readonly startClientX: number
      readonly startClientY: number
      readonly start: PipDragStart
      latest: StagePipGeometry
    }
  | {
      readonly mode: 'resize'
      readonly pointerId: number
      readonly startClientX: number
      readonly startClientY: number
      readonly start: PipResizeStart
      latest: StagePipGeometry
    }

export interface UsePipManipulationOptions {
  readonly prefsStore: UiPreferencesStore
  readonly swarmId: string | null
  readonly visible: boolean
  readonly minimized: boolean
  readonly effectiveGeometry: StagePipGeometry
  readonly containerWidth?: number | undefined
  readonly pipTitleLabel: string
  readonly onExitMaximized: () => void
}

export function usePipManipulation({
  prefsStore,
  swarmId,
  visible,
  minimized,
  effectiveGeometry,
  containerWidth,
  pipTitleLabel,
  onExitMaximized,
}: UsePipManipulationOptions) {
  const windowRef = useRef<HTMLElement | null>(null)
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null)
  const sessionRef = useRef<PointerSession | null>(null)

  const attachWindowRef = useCallback((node: HTMLElement | null): void => {
    windowRef.current = node
  }, [])

  const attachZoomLabelRef = useCallback((node: HTMLSpanElement | null): void => {
    zoomLabelRef.current = node
  }, [])

  const [narrowExpanded, setNarrowExpanded] = useState(false)
  const [observedWidth, setObservedWidth] = useState(0)
  const [prevSwarmId, setPrevSwarmId] = useState<string | null>(swarmId)

  const effectiveWidth = containerWidth ?? observedWidth
  const isNarrow = effectiveWidth > 0 && effectiveWidth < NARROW_PANE_BREAKPOINT
  const [prevNarrow, setPrevNarrow] = useState(isNarrow)

  if (swarmId !== prevSwarmId) {
    setPrevSwarmId(swarmId)
    setNarrowExpanded(false)
    onExitMaximized()
  }
  if (isNarrow !== prevNarrow) {
    setPrevNarrow(isNarrow)
    if (isNarrow) setNarrowExpanded(false)
  }

  const readBounds = useCallback((): PipContainerBounds | undefined => {
    const parent = windowRef.current?.parentElement
    const rect = parent?.getBoundingClientRect()
    const w = containerWidth ?? (rect && rect.width > 0 ? rect.width : (parent?.clientWidth ?? 0))
    const h = rect && rect.height > 0 ? rect.height : (parent?.clientHeight ?? 0)
    return w <= 0 && h <= 0 ? undefined : { width: w, height: h }
  }, [containerWidth])

  useLayoutEffect(() => {
    if (!visible || containerWidth !== undefined) return undefined
    const parent = windowRef.current?.parentElement
    if (parent === null || parent === undefined) return undefined
    const syncWidth = (): void => {
      const w = readBounds()?.width ?? 0
      const measured = Math.round(w)
      setObservedWidth((prev) => (prev === measured ? prev : measured))
    }
    syncWidth()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(syncWidth)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [containerWidth, minimized, narrowExpanded, readBounds, visible])

  const stepZoom = useCallback(
    (deltaScale: number): void => {
      onExitMaximized()
      prefsStore.setStagePipGeometry(stepPipZoom(effectiveGeometry, deltaScale, readBounds()))
    },
    [effectiveGeometry, onExitMaximized, prefsStore, readBounds],
  )

  const syncZoomText = useCallback(
    (width: number): void => {
      if (zoomLabelRef.current !== null) {
        zoomLabelRef.current.textContent = `⠿ ${pipTitleLabel} · ${String(formatPipZoomPercent(width))}%`
      }
    },
    [pipTitleLabel],
  )

  const startSession = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, session: PointerSession): boolean => {
      if (event.button > 0) return false
      const el = windowRef.current
      if (el === null) return false
      capturePointer(event.currentTarget, event.pointerId)
      el.dataset['manipulating'] = 'true'
      sessionRef.current = session
      return true
    },
    [],
  )

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.target instanceof Element && event.target.closest('button') !== null) return
      startSession(event, {
        mode: 'drag',
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        start: {
          width: effectiveGeometry.width,
          height: effectiveGeometry.height,
          originX: effectiveGeometry.offsetX,
          originY: effectiveGeometry.offsetY,
        },
        latest: effectiveGeometry,
      })
    },
    [effectiveGeometry, startSession],
  )

  const beginResize = useCallback(
    (dir: 'bl' | 'br', event: ReactPointerEvent<HTMLDivElement>): void => {
      event.stopPropagation()
      startSession(event, {
        mode: 'resize',
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        start: {
          dir,
          startWidth: effectiveGeometry.width,
          startHeight: effectiveGeometry.height,
          startOffsetX: effectiveGeometry.offsetX,
          startOffsetY: effectiveGeometry.offsetY,
        },
        latest: effectiveGeometry,
      })
    },
    [effectiveGeometry, startSession],
  )

  const moveManipulation = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const session = sessionRef.current
      const el = windowRef.current
      if (session === null || el === null || session.pointerId !== event.pointerId) return
      const dx = event.clientX - session.startClientX
      const dy = event.clientY - session.startClientY
      const next =
        session.mode === 'drag'
          ? computePipDragGeometry(session.start, dx, dy, readBounds())
          : computePipResizeGeometry(session.start, dx, dy, readBounds())
      session.latest = next
      applyPipCssVars(el, next)
      if (session.mode === 'resize') syncZoomText(next.width)
    },
    [readBounds, syncZoomText],
  )

  const endManipulation = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const session = sessionRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      sessionRef.current = null
      const el = windowRef.current
      if (el !== null) {
        delete el.dataset['manipulating']
        if (event.type === 'pointercancel') {
          applyPipCssVars(el, effectiveGeometry)
          if (session.mode === 'resize') syncZoomText(effectiveGeometry.width)
          return
        }
      }
      if (event.type === 'pointerup') {
        if (session.mode === 'drag') {
          prefsStore.setStagePipGeometry({
            offsetX: session.latest.offsetX,
            offsetY: session.latest.offsetY,
          })
        } else {
          onExitMaximized()
          prefsStore.setStagePipGeometry(session.latest)
        }
      }
    },
    [effectiveGeometry, onExitMaximized, prefsStore, syncZoomText],
  )

  return {
    attachWindowRef,
    attachZoomLabelRef,
    isNarrow,
    narrowExpanded,
    setNarrowExpanded,
    stepZoom,
    beginDrag,
    beginResize,
    moveManipulation,
    endManipulation,
  }
}
