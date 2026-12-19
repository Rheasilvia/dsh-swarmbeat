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
  arePipHostLayoutsEqual,
  clampPipGeometry,
  computePipAnchorInset,
  computePipDragGeometry,
  computePipResizeGeometry,
  formatPipZoomPercent,
  measurePipHostLayout,
  NARROW_PANE_BREAKPOINT,
  observePipHostLayout,
  PIP_CHIP_ESTIMATED_HEIGHT_PX,
  stepPipZoom,
  type PipAnchorInset,
  type PipContainerBounds,
  type PipDragStart,
  type PipHostLayout,
  type PipResizeStart,
} from './pip-geometry.ts'

const NARROW_PIP_HEADER_MAX_WIDTH = 320
const CHIP_ESTIMATED_WIDTH_PX = 260

type PointerSession =
  | {
      readonly mode: 'drag'
      readonly pointerId: number
      readonly startClientX: number
      readonly startClientY: number
      readonly start: PipDragStart
      readonly bounds: PipContainerBounds | undefined
      readonly anchor: PipAnchorInset
      latest: StagePipGeometry
    }
  | {
      readonly mode: 'resize'
      readonly pointerId: number
      readonly startClientX: number
      readonly startClientY: number
      readonly start: PipResizeStart
      readonly bounds: PipContainerBounds | undefined
      readonly anchor: PipAnchorInset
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
  const [hostLayout, setHostLayout] = useState<PipHostLayout | undefined>(undefined)
  const [prevSwarmId, setPrevSwarmId] = useState<string | null>(swarmId)

  const effectiveWidth = containerWidth ?? hostLayout?.bounds.width ?? 0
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
    const syncLayout = (): void => {
      const next = measurePipHostLayout(windowElement, containerWidth)
      setHostLayout((prev) => (arePipHostLayoutsEqual(prev, next) ? prev : next))
    }
    syncLayout()
    return observePipHostLayout(parent, syncLayout)
  }, [containerWidth, minimized, narrowExpanded, visible, windowElement])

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
    const w = containerWidth ?? hostLayout?.bounds.width ?? 0
    const h = hostLayout?.bounds.height ?? 0
    return w <= 0 && h <= 0 ? undefined : { width: w, height: h }
  }, [containerWidth, hostLayout])

  const effectiveLayout = useMemo<PipHostLayout | undefined>(
    () =>
      effectiveBounds !== undefined && hostLayout !== undefined
        ? { ...hostLayout, bounds: effectiveBounds }
        : undefined,
    [effectiveBounds, hostLayout],
  )

  const baseSize = useMemo(
    () => clampPipGeometry(savedGeometry, effectiveBounds),
    [effectiveBounds, savedGeometry],
  )

  const anchorInset = useMemo(
    () =>
      computePipAnchorInset(effectiveLayout, { width: baseSize.width, height: baseSize.height }),
    [baseSize.height, baseSize.width, effectiveLayout],
  )

  const chipAnchorInset = useMemo(
    () =>
      computePipAnchorInset(effectiveLayout, {
        width: CHIP_ESTIMATED_WIDTH_PX,
        height: PIP_CHIP_ESTIMATED_HEIGHT_PX,
      }),
    [effectiveLayout],
  )

  const effectiveGeometry = useMemo(
    () => clampPipGeometry(savedGeometry, effectiveBounds, anchorInset),
    [anchorInset, effectiveBounds, savedGeometry],
  )

  const stepZoom = useCallback(
    (deltaScale: number): void => {
      onExitMaximized()
      const measured = measurePipHostLayout(windowRef.current, containerWidth)
      const bounds = effectiveBounds ?? measured?.bounds
      const anchor =
        measured !== undefined
          ? computePipAnchorInset(measured, {
              width: effectiveGeometry.width,
              height: effectiveGeometry.height,
            })
          : anchorInset
      prefsStore.setStagePipGeometry(stepPipZoom(effectiveGeometry, deltaScale, bounds, anchor))
    },
    [anchorInset, containerWidth, effectiveBounds, effectiveGeometry, onExitMaximized, prefsStore],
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
      build: (bounds: PipContainerBounds | undefined, anchor: PipAnchorInset) => PointerSession,
    ): void => {
      if (event.button > 0) return
      const el = windowRef.current
      if (el === null) return
      capturePointer(event.currentTarget, event.pointerId)
      el.dataset['manipulating'] = 'true'
      const measured = measurePipHostLayout(el, containerWidth)
      sessionRef.current = build(measured?.bounds ?? effectiveBounds, anchorInset)
    },
    [anchorInset, containerWidth, effectiveBounds],
  )

  const beginDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      if (event.target instanceof Element && event.target.closest('button') !== null) return
      beginSession(event, (bounds, anchor) => ({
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
        anchor,
        latest: effectiveGeometry,
      }))
    },
    [beginSession, effectiveGeometry],
  )

  const beginResize = useCallback(
    (dir: 'bl' | 'br', event: ReactPointerEvent<HTMLDivElement>): void => {
      event.stopPropagation()
      beginSession(event, (bounds, anchor) => ({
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
        anchor,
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
          ? computePipDragGeometry(session.start, dx, dy, session.bounds, session.anchor)
          : computePipResizeGeometry(session.start, dx, dy, session.bounds, session.anchor)
      session.latest = next
      applyPipCssVars(el, next, session.anchor)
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
          applyPipCssVars(el, effectiveGeometry, session.anchor)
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
    anchorInset,
    chipAnchorInset,
    behindSessionPanel: effectiveLayout?.overlayPanelOpen === true,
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
