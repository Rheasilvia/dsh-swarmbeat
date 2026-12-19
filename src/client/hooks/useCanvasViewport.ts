import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  applyViewport,
  capturePointer,
  clientDeltaToSvgDelta,
  clientPointToSvgPoint,
  IDENTITY_VIEWPORT,
  isViewportTransformed,
  ZOOM_STEP_FACTOR,
  zoomViewportAtPoint,
  type CanvasViewport,
  type CanvasZoomControlsState,
  type Point2D,
  type ViewBoxRect,
} from '@client/domain/canvas-viewport'

export type { CanvasViewport, CanvasZoomControlsState } from '@client/domain/canvas-viewport'

const PAN_THRESHOLD_PX = 4
const EMPTY_DRAG_OFFSETS: Readonly<Record<string, Point2D>> = {}

export interface CanvasLayoutState {
  readonly dragOffsets: Readonly<Record<string, Point2D>>
  readonly viewport: CanvasViewport
  readonly canResetLayout: boolean
  readonly moveNode: (nodeId: string, offset: Point2D) => void
  readonly setViewport: (next: CanvasViewport) => void
  readonly resetLayout: () => void
}

export interface UseCanvasViewportOptions<T extends Element = SVGSVGElement> {
  readonly svgRef: { readonly current: T | null }
  readonly baseViewBox: ViewBoxRect
  readonly viewport: CanvasViewport
  readonly onViewportChange: (next: CanvasViewport) => void
  readonly resetKey: string | null
  readonly disabled?: boolean | undefined
}

export interface CanvasSvgHandlers<T extends Element = SVGSVGElement> {
  readonly onPointerDown: (event: ReactPointerEvent<T>) => void
  readonly onPointerMove: (event: ReactPointerEvent<T>) => void
  readonly onPointerUp: (event: ReactPointerEvent<T>) => void
  readonly onPointerCancel: (event: ReactPointerEvent<T>) => void
  readonly onClickCapture: (event: ReactMouseEvent<T>) => void
  readonly onDoubleClick: (event: ReactMouseEvent<T>) => void
}

export interface UseCanvasViewportResult<T extends Element = SVGSVGElement> {
  readonly viewBox: ViewBoxRect
  readonly isPanning: boolean
  readonly zoomControls: CanvasZoomControlsState
  readonly svgHandlers: CanvasSvgHandlers<T>
  readonly canvasRef: (node: T | null) => void
}

interface PanSession {
  readonly pointerId: number
  readonly resetKey: string | null
  readonly startClientX: number
  readonly startClientY: number
  readonly startPanX: number
  readonly startPanY: number
  readonly startViewBox: ViewBoxRect
  moved: boolean
}

export function useCanvasLayoutState(
  swarmId: string | null,
  viewMode: string = 'default',
): CanvasLayoutState {
  const [prevSwarmId, setPrevSwarmId] = useState<string | null>(swarmId)
  const [prevViewMode, setPrevViewMode] = useState<string>(viewMode)
  const [dragOffsets, setDragOffsets] =
    useState<Readonly<Record<string, Point2D>>>(EMPTY_DRAG_OFFSETS)
  const [viewport, setViewport] = useState<CanvasViewport>(IDENTITY_VIEWPORT)

  if (prevSwarmId !== swarmId) {
    setPrevSwarmId(swarmId)
    setPrevViewMode(viewMode)
    if (Object.keys(dragOffsets).length > 0) {
      setDragOffsets(EMPTY_DRAG_OFFSETS)
    }
    if (isViewportTransformed(viewport)) {
      setViewport(IDENTITY_VIEWPORT)
    }
  } else if (prevViewMode !== viewMode) {
    setPrevViewMode(viewMode)
    if (isViewportTransformed(viewport)) {
      setViewport(IDENTITY_VIEWPORT)
    }
  }

  const moveNode = useCallback(
    (nodeId: string, offset: Point2D) => setDragOffsets((prev) => ({ ...prev, [nodeId]: offset })),
    [],
  )

  const resetLayout = useCallback(() => {
    setDragOffsets(EMPTY_DRAG_OFFSETS)
    setViewport(IDENTITY_VIEWPORT)
  }, [])

  const canResetLayout = Object.keys(dragOffsets).length > 0 || isViewportTransformed(viewport)

  return {
    dragOffsets,
    viewport,
    canResetLayout,
    moveNode,
    setViewport,
    resetLayout,
  }
}

export function useCanvasViewport<T extends Element = SVGSVGElement>({
  svgRef,
  baseViewBox,
  viewport,
  onViewportChange,
  resetKey,
  disabled = false,
}: UseCanvasViewportOptions<T>): UseCanvasViewportResult<T> {
  const [prevResetKey, setPrevResetKey] = useState<string | null>(resetKey)
  const [isPanning, setIsPanning] = useState(false)

  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey)
    if (isPanning) {
      setIsPanning(false)
    }
  }

  const viewportRef = useRef(viewport)
  const committedViewportRef = useRef(viewport)
  const baseViewBoxRef = useRef(baseViewBox)
  const disabledRef = useRef(disabled)
  const onViewportChangeRef = useRef(onViewportChange)
  const resetKeyRef = useRef(resetKey)
  const panSessionRef = useRef<PanSession | null>(null)
  const suppressClickRef = useRef(false)
  const elementRef = useRef<T | null>(null)
  const [targetElement, setTargetElement] = useState<T | null>(null)

  const canvasRef = useCallback((node: T | null): void => {
    elementRef.current = node
    setTargetElement((prev) => (prev === node ? prev : node))
  }, [])

  useLayoutEffect(() => {
    viewportRef.current = viewport
    committedViewportRef.current = viewport
    baseViewBoxRef.current = baseViewBox
    disabledRef.current = disabled
    onViewportChangeRef.current = onViewportChange
    resetKeyRef.current = resetKey
  })

  useLayoutEffect(() => {
    const resolved = elementRef.current ?? svgRef.current
    if (resolved !== null) {
      setTargetElement((prev) => (prev === resolved ? prev : resolved))
    }
  }, [disabled, resetKey, svgRef])

  useLayoutEffect(() => {
    panSessionRef.current = null
    suppressClickRef.current = false
  }, [resetKey])

  const commitViewport = useCallback((next: CanvasViewport) => {
    if (next === viewportRef.current) return
    viewportRef.current = next
    onViewportChangeRef.current(next)
  }, [])

  const reset = useCallback(() => {
    panSessionRef.current = null
    suppressClickRef.current = false
    setIsPanning(false)
    commitViewport(IDENTITY_VIEWPORT)
  }, [commitViewport])

  const scaleAroundCenter = useCallback(
    (factor: number) => {
      const current = viewportRef.current
      const base = baseViewBoxRef.current
      const anchor: Point2D = {
        x: base.x + base.width / 2 + current.panX,
        y: base.y + base.height / 2 + current.panY,
      }
      commitViewport(zoomViewportAtPoint(current, base, anchor, current.zoom * factor))
    },
    [commitViewport],
  )

  const zoomIn = useCallback(() => scaleAroundCenter(ZOOM_STEP_FACTOR), [scaleAroundCenter])
  const zoomOut = useCallback(() => scaleAroundCenter(1 / ZOOM_STEP_FACTOR), [scaleAroundCenter])

  useEffect(() => {
    const svg = targetElement
    if (svg === null) return undefined

    const handleWheel = (event: Event): void => {
      if (!(event instanceof WheelEvent) || event.deltaY === 0) return
      event.preventDefault()
      if (disabledRef.current) return
      if (panSessionRef.current !== null) {
        panSessionRef.current = null
        setIsPanning(false)
      }
      const deltaScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 240 : 1
      const clampedDelta = Math.max(-300, Math.min(300, event.deltaY * deltaScale))
      const sensitivity = event.ctrlKey ? 0.01 : 0.0018
      const factor = Math.exp(-clampedDelta * sensitivity)
      const current = viewportRef.current
      const base = baseViewBoxRef.current
      const currentViewBox = applyViewport(base, current)
      const allowScreenCtm = current === committedViewportRef.current
      const anchor = clientPointToSvgPoint(
        svg,
        event.clientX,
        event.clientY,
        currentViewBox,
        allowScreenCtm,
      )
      commitViewport(zoomViewportAtPoint(current, base, anchor, current.zoom * factor))
    }

    svg.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      svg.removeEventListener('wheel', handleWheel)
    }
  }, [commitViewport, targetElement])

  const onPointerDown = useCallback((event: ReactPointerEvent<T>) => {
    suppressClickRef.current = false
    if (event.button !== 0 || disabledRef.current) return
    const current = viewportRef.current
    panSessionRef.current = {
      pointerId: event.pointerId,
      resetKey: resetKeyRef.current,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPanX: current.panX,
      startPanY: current.panY,
      startViewBox: applyViewport(baseViewBoxRef.current, current),
      moved: false,
    }
  }, [])

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<T>) => {
      const session = panSessionRef.current
      if (session === null || event.pointerId !== session.pointerId) return
      if (disabledRef.current || session.resetKey !== resetKeyRef.current) {
        panSessionRef.current = null
        setIsPanning(false)
        return
      }
      const clientDx = event.clientX - session.startClientX
      const clientDy = event.clientY - session.startClientY
      if (!session.moved) {
        if (Math.hypot(clientDx, clientDy) <= PAN_THRESHOLD_PX) return
        session.moved = true
        capturePointer(event.currentTarget, event.pointerId)
        setIsPanning(true)
      }
      const svgDelta = clientDeltaToSvgDelta(
        elementRef.current ?? svgRef.current,
        clientDx,
        clientDy,
        session.startViewBox,
      )
      commitViewport({
        zoom: viewportRef.current.zoom,
        panX: session.startPanX - svgDelta.x,
        panY: session.startPanY - svgDelta.y,
      })
    },
    [commitViewport, svgRef],
  )

  const onPointerUp = useCallback((event: ReactPointerEvent<T>) => {
    const session = panSessionRef.current
    if (session === null || event.pointerId !== session.pointerId) return
    if (session.moved) {
      suppressClickRef.current = true
    }
    panSessionRef.current = null
    setIsPanning(false)
  }, [])

  const onPointerCancel = useCallback((event: ReactPointerEvent<T>) => {
    const session = panSessionRef.current
    if (session === null || event.pointerId !== session.pointerId) return
    panSessionRef.current = null
    suppressClickRef.current = false
    setIsPanning(false)
  }, [])

  const onClickCapture = useCallback((event: ReactMouseEvent<T>) => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
  }, [])

  const onDoubleClick = useCallback(
    (event: ReactMouseEvent<T>) => {
      const target = event.target
      const onSymbol =
        target instanceof Element && target.closest('[role="graphics-symbol"]') !== null
      if (!onSymbol && isViewportTransformed(viewportRef.current)) {
        reset()
      }
    },
    [reset],
  )

  const viewBox = useMemo(() => applyViewport(baseViewBox, viewport), [baseViewBox, viewport])
  const transformed = isViewportTransformed(viewport)

  const zoomControls = useMemo<CanvasZoomControlsState>(
    () => ({
      zoom: viewport.zoom,
      isTransformed: transformed,
      zoomIn,
      zoomOut,
      reset,
    }),
    [reset, transformed, viewport.zoom, zoomIn, zoomOut],
  )

  const svgHandlers = useMemo<CanvasSvgHandlers<T>>(
    () => ({
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClickCapture,
      onDoubleClick,
    }),
    [onClickCapture, onDoubleClick, onPointerCancel, onPointerDown, onPointerMove, onPointerUp],
  )

  return {
    viewBox,
    isPanning,
    zoomControls,
    svgHandlers,
    canvasRef,
  }
}
