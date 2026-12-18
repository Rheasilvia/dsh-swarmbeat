import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { capturePointer } from '@client/domain/canvas-viewport'
import type { StagePipGeometry, UiPreferencesStore } from '@client/state/preferences'
import {
  applyPipCssVars,
  clampPipGeometry,
  computePipDragGeometry,
  computePipResizeGeometry,
  formatPipZoomPercent,
  NARROW_PANE_BREAKPOINT,
  stepPipZoom,
  type PipContainerBounds,
  type PipDragStart,
  type PipResizeStart,
} from './pip-geometry.ts'

const NARROW_PIP_HEADER_MAX_WIDTH = 320

type PointerSession =
  | {
      readonly mode: 'drag'
      readonly pointerId: number
      readonly startClientX: number
      readonly startClientY: number
      readonly start: PipDragStart
      readonly bounds: PipContainerBounds | undefined
      latest: StagePipGeometry
    }
  | {
      readonly mode: 'resize'
      readonly pointerId: number
      readonly startClientX: number
      readonly startClientY: number
      readonly start: PipResizeStart
      readonly bounds: PipContainerBounds | undefined
      latest: StagePipGeometry
    }

export interface UsePipManipulationOptions {
  readonly prefsStore: UiPreferencesStore
  readonly swarmId: string | null
  readonly visible: boolean
  readonly minimized: boolean
  readonly savedGeometry: StagePipGeometry
  readonly containerWidth?: number | undefined
  readonly pipTitleLabel: string
  readonly onExitMaximized: () => void
}

function measureParentBounds(
  node: HTMLElement | null,
  containerWidth?: number,
): PipContainerBounds | undefined {
  const parent = node?.parentElement
  const rect = parent?.getBoundingClientRect()
  const w = Math.round(
    containerWidth ?? (rect && rect.width > 0 ? rect.width : (parent?.clientWidth ?? 0)),
  )
  const h = Math.round(rect && rect.height > 0 ? rect.height : (parent?.clientHeight ?? 0))
  return w <= 0 && h <= 0 ? undefined : { width: w, height: h }
}

function syncNarrowPipAttr(el: HTMLElement, width: number): void {
  if (width <= NARROW_PIP_HEADER_MAX_WIDTH) {
    el.dataset['narrowPip'] = 'true'
  } else {
    delete el.dataset['narrowPip']
  }
}

export function focusPipRestoreFallback(opener: HTMLElement | null): void {
  if (opener !== null && opener.isConnected) {
    opener.focus()
    return
  }
  const fallback =
    document.querySelector<HTMLElement>('[data-testid="swarm-status-stage-pip"]') ??
    document.querySelector<HTMLElement>('[data-testid="swarm-stage-pop-out"]') ??
    document.querySelector<HTMLElement>('[data-composer-input]')
  fallback?.focus()
}

export function usePipManipulation({
  prefsStore,
  swarmId,
  visible,
  minimized,
  savedGeometry,
  containerWidth,
  pipTitleLabel,
  onExitMaximized,
}: UsePipManipulationOptions) {
  const windowRef = useRef<HTMLElement | null>(null)
  const [windowElement, setWindowElement] = useState<HTMLElement | null>(null)
  const zoomLabelRef = useRef<HTMLSpanElement | null>(null)
  const sessionRef = useRef<PointerSession | null>(null)

  const attachWindowRef = useCallback((node: HTMLElement | null): void => {
    windowRef.current = node
    setWindowElement((prev) => (prev === node ? prev : node))
  }, [])

  const [narrowExpanded, setNarrowExpanded] = useState(false)
  const [observedBounds, setObservedBounds] = useState<PipContainerBounds | undefined>(undefined)
  const [prevSwarmId, setPrevSwarmId] = useState<string | null>(swarmId)

  const effectiveWidth = containerWidth ?? observedBounds?.width ?? 0
  const isNarrow = effectiveWidth > 0 && effectiveWidth < NARROW_PANE_BREAKPOINT
  const [prevNarrow, setPrevNarrow] = useState(isNarrow)

  if (swarmId !== prevSwarmId) {
    setPrevSwarmId(swarmId)
    setNarrowExpanded(false)
  }
  if (isNarrow !== prevNarrow) {
    setPrevNarrow(isNarrow)
    if (isNarrow) setNarrowExpanded(false)
  }

  const lastSwarmIdRef = useRef(swarmId)
  useEffect(() => {
    if (lastSwarmIdRef.current !== swarmId) {
      lastSwarmIdRef.current = swarmId
      onExitMaximized()
    }
  }, [onExitMaximized, swarmId])

  const pendingFocusRef = useRef<'chip' | 'window' | 'close' | null>(null)
  const openerFocusRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    if (visible && typeof document !== 'undefined') {
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        (windowElement === null || !windowElement.contains(active))
      ) {
        openerFocusRef.current = active
      }
    }
  }, [visible, windowElement])

  useLayoutEffect(() => {
    const target = pendingFocusRef.current
    if (target === null) return
    if (target === 'close' && !visible) {
      pendingFocusRef.current = null
      focusPipRestoreFallback(openerFocusRef.current)
      return
    }
    const hostEl = windowRef.current ?? windowElement
    if (!visible || hostEl === null) return
    if (target === 'chip' && minimized) {
      pendingFocusRef.current = null
      hostEl.querySelector<HTMLElement>('[data-testid="swarm-stage-pip-expand-chip"]')?.focus()
      return
    }
    if (target === 'window' && !minimized) {
      pendingFocusRef.current = null
      const focusTarget =
        hostEl.querySelector<HTMLElement>('[data-testid="swarm-stage-pip-minimize"]') ??
        hostEl.querySelector<HTMLElement>('[data-testid="swarm-stage-pip-expand"]')
      focusTarget?.focus()
    }
  }, [minimized, visible, windowElement])

  const scheduleFocusRestore = useCallback((target: 'chip' | 'window' | 'close'): void => {
    pendingFocusRef.current = target
  }, [])

  useLayoutEffect(() => {
    const parent = windowElement?.parentElement
    if (!visible || parent === null || parent === undefined) return undefined
    const syncBounds = (): void => {
      const next = measureParentBounds(windowElement)
      setObservedBounds((prev) => {
        if (next === undefined) return prev === undefined ? prev : undefined
        if (prev !== undefined && prev.width === next.width && prev.height === next.height) {
          return prev
        }
        return next
      })
    }
    syncBounds()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(syncBounds)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [minimized, narrowExpanded, visible, windowElement])

  useEffect(() => {
    const clearManipulating = (): void => {
      sessionRef.current = null
      if (windowRef.current !== null) {
        delete windowRef.current.dataset['manipulating']
      }
    }
    if (!visible || minimized) {
      clearManipulating()
    }
    return clearManipulating
  }, [minimized, visible, windowElement])

  const effectiveBounds = useMemo<PipContainerBounds | undefined>(() => {
    const w = containerWidth ?? observedBounds?.width ?? 0
    const h = observedBounds?.height ?? 0
    return w <= 0 && h <= 0 ? undefined : { width: w, height: h }
  }, [containerWidth, observedBounds])

  const effectiveGeometry = useMemo(
    () => clampPipGeometry(savedGeometry, effectiveBounds),
    [effectiveBounds, savedGeometry],
  )

  const stepZoom = useCallback(
    (deltaScale: number): void => {
      onExitMaximized()
      const bounds = effectiveBounds ?? measureParentBounds(windowRef.current, containerWidth)
      prefsStore.setStagePipGeometry(stepPipZoom(effectiveGeometry, deltaScale, bounds))
    },
    [containerWidth, effectiveBounds, effectiveGeometry, onExitMaximized, prefsStore],
  )

  const syncResizeDom = useCallback(
    (el: HTMLElement, width: number): void => {
      if (zoomLabelRef.current !== null) {
        zoomLabelRef.current.textContent = `${pipTitleLabel} · ${String(formatPipZoomPercent(width))}%`
      }
      syncNarrowPipAttr(el, width)
    },
    [pipTitleLabel],
  )

  const beginSession = useCallback(
    (
      event: ReactPointerEvent<HTMLDivElement>,
      build: (bounds: PipContainerBounds | undefined) => PointerSession,
    ): void => {
      if (event.button > 0) return
      const el = windowRef.current
      if (el === null) return
      capturePointer(event.currentTarget, event.pointerId)
      el.dataset['manipulating'] = 'true'
      sessionRef.current = build(measureParentBounds(el, containerWidth) ?? effectiveBounds)
    },
    [containerWidth, effectiveBounds],
  )

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.target instanceof Element && event.target.closest('button') !== null) return
      beginSession(event, (bounds) => ({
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
        bounds,
        latest: effectiveGeometry,
      }))
    },
    [beginSession, effectiveGeometry],
  )

  const beginResize = useCallback(
    (dir: 'bl' | 'br', event: ReactPointerEvent<HTMLDivElement>): void => {
      event.stopPropagation()
      beginSession(event, (bounds) => ({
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
        bounds,
        latest: effectiveGeometry,
      }))
    },
    [beginSession, effectiveGeometry],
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
          ? computePipDragGeometry(session.start, dx, dy, session.bounds)
          : computePipResizeGeometry(session.start, dx, dy, session.bounds)
      session.latest = next
      applyPipCssVars(el, next)
      if (session.mode === 'resize') syncResizeDom(el, next.width)
    },
    [syncResizeDom],
  )

  const endManipulation = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const session = sessionRef.current
      if (session === null || session.pointerId !== event.pointerId) return
      sessionRef.current = null
      const el = windowRef.current
      if (el !== null) {
        delete el.dataset['manipulating']
        if (event.type === 'pointercancel' || event.type === 'lostpointercapture') {
          applyPipCssVars(el, effectiveGeometry)
          if (session.mode === 'resize') syncResizeDom(el, effectiveGeometry.width)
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
    [effectiveGeometry, onExitMaximized, prefsStore, syncResizeDom],
  )

  return {
    attachWindowRef,
    zoomLabelRef,
    windowElement,
    effectiveGeometry,
    isNarrow,
    narrowExpanded,
    setNarrowExpanded,
    scheduleFocusRestore,
    stepZoom,
    beginDrag,
    beginResize,
    moveManipulation,
    endManipulation,
  }
}
