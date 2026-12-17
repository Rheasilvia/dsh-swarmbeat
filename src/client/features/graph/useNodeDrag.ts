import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { Point2D, ViewBoxRect } from './layout.ts'

const DRAG_THRESHOLD_PX = 4

interface DragSession {
  readonly pointerId: number
  readonly nodeId: string
  readonly swarmId: string | null
  readonly startClientX: number
  readonly startClientY: number
  readonly startOffset: Point2D
  readonly frozenViewBox: ViewBoxRect
  moved: boolean
}

interface ActiveDragState {
  readonly nodeId: string
  readonly frozenViewBox: ViewBoxRect
}

export interface UseNodeDragOptions {
  readonly svgRef: RefObject<SVGSVGElement | null>
  readonly swarmId: string | null
  readonly computedViewBox: ViewBoxRect
  readonly dragOffsets: Readonly<Record<string, Point2D>>
  readonly onMoveNode: (nodeId: string, offset: Point2D) => void
  readonly onSelectNode: (nodeId: string) => void
}

export interface UseNodeDragResult {
  readonly activeViewBox: ViewBoxRect
  readonly draggingNodeId: string | null
  readonly handleNodePointerDown: (nodeId: string, event: ReactPointerEvent<SVGGElement>) => void
  readonly handleSvgPointerMove: (event: ReactPointerEvent<SVGSVGElement>) => void
  readonly handleSvgPointerUp: (event: ReactPointerEvent<SVGSVGElement>) => void
  readonly handleSvgPointerCancel: (event: ReactPointerEvent<SVGSVGElement>) => void
  readonly handleNodeClick: (nodeId: string) => void
}

function tryInvertScreenCtm(svg: SVGSVGElement): DOMMatrix | null {
  if (typeof svg.getScreenCTM !== 'function') return null
  const ctm = svg.getScreenCTM()
  if (ctm === null) return null
  try {
    const inv = ctm.inverse()
    if (
      Number.isFinite(inv.a) &&
      Number.isFinite(inv.b) &&
      Number.isFinite(inv.c) &&
      Number.isFinite(inv.d)
    ) {
      return inv
    }
    return null
  } catch {
    return null
  }
}

function clientDeltaToSvgDelta(
  svg: SVGSVGElement | null,
  clientDx: number,
  clientDy: number,
  viewBox: ViewBoxRect,
): Point2D {
  if (svg !== null) {
    const inv = tryInvertScreenCtm(svg)
    if (inv !== null) {
      return {
        x: inv.a * clientDx + inv.c * clientDy,
        y: inv.b * clientDx + inv.d * clientDy,
      }
    }
    const rect = svg.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const scale = Math.max(viewBox.width / rect.width, viewBox.height / rect.height)
      return { x: clientDx * scale, y: clientDy * scale }
    }
  }
  return { x: clientDx, y: clientDy }
}

function capturePointer(target: SVGGElement, pointerId: number): void {
  if (typeof target.setPointerCapture !== 'function') return
  try {
    target.setPointerCapture(pointerId)
  } catch {
    return
  }
}

export function useNodeDrag({
  svgRef,
  swarmId,
  computedViewBox,
  dragOffsets,
  onMoveNode,
  onSelectNode,
}: UseNodeDragOptions): UseNodeDragResult {
  const sessionRef = useRef<DragSession | null>(null)
  const suppressClickNodeRef = useRef<string | null>(null)
  const [prevSwarmId, setPrevSwarmId] = useState(swarmId)
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null)

  if (prevSwarmId !== swarmId) {
    setPrevSwarmId(swarmId)
    if (activeDrag !== null) {
      setActiveDrag(null)
    }
  }

  const handleNodePointerDown = useCallback(
    (nodeId: string, event: ReactPointerEvent<SVGGElement>) => {
      suppressClickNodeRef.current = null
      if (event.button !== 0) return
      capturePointer(event.currentTarget, event.pointerId)
      const startOffset = dragOffsets[nodeId] ?? { x: 0, y: 0 }
      sessionRef.current = {
        pointerId: event.pointerId,
        nodeId,
        swarmId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startOffset,
        frozenViewBox: activeDrag?.frozenViewBox ?? computedViewBox,
        moved: false,
      }
    },
    [activeDrag?.frozenViewBox, computedViewBox, dragOffsets, swarmId],
  )

  const handleSvgPointerMove = useCallback(
    (event: ReactPointerEvent<SVGSVGElement>) => {
      const session = sessionRef.current
      if (session === null || event.pointerId !== session.pointerId) return
      if (session.swarmId !== swarmId) {
        sessionRef.current = null
        setActiveDrag(null)
        return
      }
      const clientDx = event.clientX - session.startClientX
      const clientDy = event.clientY - session.startClientY
      if (!session.moved) {
        if (Math.hypot(clientDx, clientDy) <= DRAG_THRESHOLD_PX) return
        session.moved = true
        setActiveDrag({ nodeId: session.nodeId, frozenViewBox: session.frozenViewBox })
      }
      const svgDelta = clientDeltaToSvgDelta(
        svgRef.current,
        clientDx,
        clientDy,
        session.frozenViewBox,
      )
      onMoveNode(session.nodeId, {
        x: session.startOffset.x + svgDelta.x,
        y: session.startOffset.y + svgDelta.y,
      })
    },
    [onMoveNode, svgRef, swarmId],
  )

  const handleSvgPointerUp = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
    const session = sessionRef.current
    if (session === null || event.pointerId !== session.pointerId) return
    if (session.moved) {
      suppressClickNodeRef.current = session.nodeId
    }
    sessionRef.current = null
    setActiveDrag(null)
  }, [])

  const handleSvgPointerCancel = useCallback((event: ReactPointerEvent<SVGSVGElement>) => {
    const session = sessionRef.current
    if (session === null || event.pointerId !== session.pointerId) return
    sessionRef.current = null
    suppressClickNodeRef.current = null
    setActiveDrag(null)
  }, [])

  const handleNodeClick = useCallback(
    (nodeId: string) => {
      if (suppressClickNodeRef.current === nodeId) {
        suppressClickNodeRef.current = null
        return
      }
      onSelectNode(nodeId)
    },
    [onSelectNode],
  )

  return {
    activeViewBox: activeDrag !== null ? activeDrag.frozenViewBox : computedViewBox,
    draggingNodeId: activeDrag?.nodeId ?? null,
    handleNodePointerDown,
    handleSvgPointerMove,
    handleSvgPointerUp,
    handleSvgPointerCancel,
    handleNodeClick,
  }
}
