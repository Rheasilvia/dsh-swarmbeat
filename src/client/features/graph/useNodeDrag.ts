import {
  useCallback,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { Point2D, ViewBoxRect } from '@client/features/graph/layout/topology'
import { capturePointer, clientDeltaToSvgDelta } from '@client/domain/canvas-viewport'

const DRAG_THRESHOLD_PX = 4

interface DragSession {
  readonly pointerId: number
  readonly nodeId: string
  readonly swarmId: string | null
  readonly startClientX: number
  readonly startClientY: number
  readonly startOffset: Point2D
  readonly startZoom: number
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
  readonly zoom?: number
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

export function useNodeDrag({
  svgRef,
  swarmId,
  computedViewBox,
  zoom = 1,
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
      event.stopPropagation()
      capturePointer(event.currentTarget, event.pointerId)
      const startOffset = dragOffsets[nodeId] ?? { x: 0, y: 0 }
      sessionRef.current = {
        pointerId: event.pointerId,
        nodeId,
        swarmId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startOffset,
        startZoom: zoom,
        frozenViewBox: activeDrag?.frozenViewBox ?? computedViewBox,
        moved: false,
      }
    },
    [activeDrag?.frozenViewBox, computedViewBox, dragOffsets, swarmId, zoom],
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
      const zoomedViewBox =
        session.startZoom === 1
          ? session.frozenViewBox
          : {
              ...session.frozenViewBox,
              width: session.frozenViewBox.width / session.startZoom,
              height: session.frozenViewBox.height / session.startZoom,
            }
      const svgDelta = clientDeltaToSvgDelta(svgRef.current, clientDx, clientDy, zoomedViewBox)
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

export function chainPointerHandler<E extends ReactPointerEvent<SVGSVGElement>>(
  first: (event: E) => void,
  second: (event: E) => void,
): (event: E) => void {
  return (event: E) => {
    first(event)
    second(event)
  }
}
