import { memo, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { isCoordinatorMember } from '@shared'
import { CanvasZoomControls } from '@client/components/CanvasZoomControls'
import { formatViewBox, type Point2D } from '@client/domain/canvas-viewport'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { MemberAvatarSvg } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import {
  isHeldOrPausedDisplayState,
  resolveMemberDisplayRole,
  resolveMemberDisplayState,
} from '@client/domain/member-display'
import { useCanvasViewport, type CanvasViewport } from '@client/hooks/useCanvasViewport'
import { EdgeSignal, NodeSignal } from './GraphMessageSignal.tsx'
import signal from './GraphMessageSignal.module.css'
import css from './SwarmGraphCanvas.module.css'
import { describeFullAnnulusPath, describeSectorPath, layoutNodes } from './layout.ts'
import { routeEdges } from './routing.ts'
import { chainPointerHandler } from './svg-coords.ts'
import type { GraphTimelineEdge, GraphTimelineNode, GraphTimelineSnapshot } from './timeline.ts'
import type { SelectedGraphEdgeKey } from './useGraphReplay.ts'
import { useNodeDrag } from './useNodeDrag.ts'

export interface SwarmGraphCanvasProps {
  readonly swarmId: string | null
  readonly timeline: GraphTimelineSnapshot
  readonly dragOffsets: Readonly<Record<string, Point2D>>
  readonly viewport: CanvasViewport
  readonly signalDurationMs: number
  readonly paused: boolean
  readonly fast: boolean
  readonly selectedNodeId: string | null
  readonly selectedEdge: SelectedGraphEdgeKey | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onViewportChange: (next: CanvasViewport) => void
  readonly onMoveNode: (nodeId: string, offset: Point2D) => void
  readonly onSelectNode: (nodeId: string) => void
  readonly onSelectEdge: (edge: GraphTimelineEdge) => void
}

const arrowFills = {
  mention: 'var(--dsw-alias-label-tertiary, rgba(148, 163, 184, 0.72))',
  active: 'var(--swarm-accent)',
  signal: 'var(--swarm-graph-signal)',
}

function dotClassForNode(node: GraphTimelineNode): string | undefined {
  const displayState = resolveMemberDisplayState(node)
  if (displayState === 'failed') return css['nodeDotFailed']
  if (displayState === 'killed' || displayState === 'retired' || displayState === 'stopped') {
    return css['nodeDotKilled']
  }
  if (displayState === 'done') return css['nodeDotDone']
  if (isHeldOrPausedDisplayState(displayState)) return css['nodeDotPaused']
  if (displayState === 'working') return css['nodeDotWorking']
  return css['nodeDotWaiting']
}

export const SwarmGraphCanvas = memo(function SwarmGraphCanvas({
  swarmId,
  timeline: { nodes, edges, currentPost },
  dragOffsets,
  viewport,
  signalDurationMs,
  paused,
  fast,
  selectedNodeId,
  selectedEdge,
  t,
  onViewportChange,
  onMoveNode,
  onSelectNode,
  onSelectEdge,
}: SwarmGraphCanvasProps) {
  const canvasLabel = t('graph.canvasLabel')
  const edgeLabelPrefix = t('graph.edgeLabel')
  const markerId = useId()
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [focusedNodeId, setFocusedNodeId] = useState<string | null>(null)
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  const [focusedEdgeId, setFocusedEdgeId] = useState<string | null>(null)

  const sender = currentPost?.agent.toLowerCase()
  const { currentEdges, recipients } = useMemo(() => {
    const currentEdges = new Set<GraphTimelineEdge>()
    const recipients = new Set<string>()
    for (const edge of edges) {
      if (edge.latestSeq !== currentPost?.seq || edge.from !== sender) continue
      currentEdges.add(edge)
      recipients.add(edge.to)
    }
    return { currentEdges, recipients }
  }, [edges, currentPost?.seq, sender])
  const layout = useMemo(() => layoutNodes(nodes, dragOffsets), [dragOffsets, nodes])
  const { positions, viewBox: computedViewBox, sectors, outerRingR } = layout
  const {
    activeViewBox,
    draggingNodeId,
    handleNodePointerDown,
    handleSvgPointerMove: dragSvgPointerMove,
    handleSvgPointerUp: dragSvgPointerUp,
    handleSvgPointerCancel: dragSvgPointerCancel,
    handleNodeClick,
  } = useNodeDrag({
    svgRef,
    swarmId,
    computedViewBox,
    zoom: viewport.zoom,
    dragOffsets,
    onMoveNode,
    onSelectNode,
  })
  const { viewBox, isPanning, zoomControls, svgHandlers } = useCanvasViewport({
    svgRef,
    baseViewBox: activeViewBox,
    viewport,
    onViewportChange,
    resetKey: swarmId,
    disabled: draggingNodeId !== null,
  })
  const coordinatorId = useMemo(
    () =>
      (
        nodes.find((node) => isCoordinatorMember({ name: node.displayName, role: node.role })) ??
        nodes[0]
      )?.id,
    [nodes],
  )
  const routedEdges = useMemo(
    () => routeEdges(positions, edges, coordinatorId, outerRingR),
    [coordinatorId, edges, outerRingR, positions],
  )
  const displayNames = useMemo(
    () => new Map(nodes.map((node) => [node.id, node.displayName])),
    [nodes],
  )

  const focusNodeId = hoveredNodeId ?? focusedNodeId ?? selectedNodeId
  const connectedToFocus = useMemo(() => {
    if (focusNodeId === null) return new Set<string>()
    const set = new Set<string>([focusNodeId])
    for (const edge of edges) {
      if (edge.from === focusNodeId) set.add(edge.to)
      if (edge.to === focusNodeId) set.add(edge.from)
    }
    return set
  }, [edges, focusNodeId])

  return (
    <div className={css['canvasWrap']}>
      <svg
        ref={svgRef}
        aria-label={canvasLabel}
        viewBox={formatViewBox(viewBox)}
        className={cx(css['svg'], signal['canvas'])}
        data-dragging={draggingNodeId !== null ? 'true' : undefined}
        data-panning={isPanning ? 'true' : undefined}
        data-paused={paused || undefined}
        data-fast={fast || undefined}
        style={{ '--signal-duration': `${String(signalDurationMs)}ms` } as CSSProperties}
        {...svgHandlers}
        onPointerMove={chainPointerHandler(dragSvgPointerMove, svgHandlers.onPointerMove)}
        onPointerUp={chainPointerHandler(dragSvgPointerUp, svgHandlers.onPointerUp)}
        onPointerCancel={chainPointerHandler(dragSvgPointerCancel, svgHandlers.onPointerCancel)}
      >
        <defs>
          {Object.entries(arrowFills).map(([kind, fill]) => (
            <marker
              key={kind}
              id={markerId + '-' + kind}
              markerWidth={7}
              markerHeight={7}
              refX={5.5}
              refY={3.5}
              orient="auto"
            >
              <path d="M0.5,0.5 L6.5,3.5 L0.5,6.5 z" fill={fill} />
            </marker>
          ))}
        </defs>

        {sectors.map((sector) => {
          const labelAngle = sector.isFullCircle
            ? -Math.PI / 2
            : (sector.startAngle + sector.endAngle) / 2
          const labelR = sector.outerR - 11
          return (
            <g key={sector.id} data-testid={`swarm-graph-sector-${sector.id}`} pointerEvents="none">
              <path
                d={
                  sector.isFullCircle
                    ? describeFullAnnulusPath(sector.innerR, sector.outerR)
                    : describeSectorPath(sector)
                }
                fill={sector.color}
                fillOpacity={0.07}
                fillRule={sector.isFullCircle ? 'evenodd' : undefined}
                stroke={sector.color}
                strokeOpacity={0.28}
                strokeDasharray="4 4"
              />
              <text
                x={Math.cos(labelAngle) * labelR}
                y={Math.sin(labelAngle) * labelR}
                textAnchor="middle"
                className={css['sectorLabel']}
              >
                {sector.label}
              </text>
            </g>
          )
        })}

        {routedEdges.map((geom) => {
          const { edge } = geom
          const edgeId = `${edge.from}->${edge.to}:${edge.kind}`
          const carrying = currentEdges.has(edge)
          const strokeWidth = 1.25 + Math.min(2.6, (edge.count - 1) * 0.55)
          const isSelectedEdge =
            selectedEdge !== null &&
            selectedEdge.from === edge.from &&
            selectedEdge.to === edge.to &&
            selectedEdge.kind === edge.kind
          const isHoveredEdge = hoveredEdgeId === edgeId || focusedEdgeId === edgeId
          const isFocusActive =
            isSelectedEdge ||
            isHoveredEdge ||
            (focusNodeId !== null && (edge.from === focusNodeId || edge.to === focusNodeId))
          const dimmed =
            (focusNodeId !== null && !isFocusActive) || (selectedEdge !== null && !isSelectedEdge)
          const showCount = carrying || isFocusActive || isSelectedEdge || isHoveredEdge
          const fromLabel = displayNames.get(edge.from) ?? edge.from
          const toLabel = displayNames.get(edge.to) ?? edge.to

          return (
            <g
              key={edgeId}
              role="graphics-symbol"
              tabIndex={0}
              aria-current={isSelectedEdge ? 'true' : undefined}
              aria-label={`${edgeLabelPrefix}: @${fromLabel} -> @${toLabel} (${String(edge.count)})`}
              className={css['edgeGroup']}
              data-kind={edge.kind}
              data-active={isFocusActive ? 'true' : undefined}
              data-selected={isSelectedEdge ? 'true' : undefined}
              data-dimmed={dimmed ? 'true' : undefined}
              data-testid={`swarm-graph-edge-${edge.from}-${edge.to}`}
              onMouseEnter={() => setHoveredEdgeId(edgeId)}
              onMouseLeave={() => setHoveredEdgeId((prev) => (prev === edgeId ? null : prev))}
              onFocus={() => setFocusedEdgeId(edgeId)}
              onBlur={() => setFocusedEdgeId((prev) => (prev === edgeId ? null : prev))}
              onClick={() => onSelectEdge(edge)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelectEdge(edge)
                }
              }}
            >
              <path
                d={geom.path}
                className={css['edgePath']}
                strokeWidth={strokeWidth}
                strokeDasharray={edge.kind === 'all' ? '5 4' : undefined}
                markerEnd={
                  isFocusActive || edge.kind === 'all'
                    ? `url(#${markerId}-active)`
                    : `url(#${markerId}-mention)`
                }
              />
              {carrying && (
                <EdgeSignal
                  key={currentPost?.seq}
                  path={geom.path}
                  width={strokeWidth}
                  broadcast={edge.kind === 'all'}
                  markerId={markerId}
                />
              )}
              {showCount ? (
                <g
                  key={carrying ? `count-${currentPost?.seq}` : 'count'}
                  className={carrying ? signal['count'] : undefined}
                >
                  <circle cx={geom.labelX} cy={geom.labelY} r={9} className={css['edgeLabelBg']} />
                  <text
                    x={geom.labelX}
                    y={geom.labelY + 3.5}
                    textAnchor="middle"
                    className={css['edgeLabel']}
                  >
                    {String(edge.count)}
                  </text>
                </g>
              ) : null}
            </g>
          )
        })}

        {nodes.map((node) => {
          const pos = positions.get(node.id)
          if (pos === undefined) return null
          const active =
            focusNodeId !== null
              ? connectedToFocus.has(node.id)
              : selectedEdge !== null
                ? selectedEdge.from === node.id || selectedEdge.to === node.id
                : false
          const dimmed = (focusNodeId !== null && !active) || (selectedEdge !== null && !active)
          const isSelected = selectedNodeId === node.id
          const displayRole = resolveMemberDisplayRole({
            name: node.displayName,
            role: node.role,
            duty: node.duty,
            public_role: node.public_role,
          })
          const displayState = resolveMemberDisplayState(node)
          const dotClass = dotClassForNode(node)
          const rx = pos.x - pos.width / 2
          const ry = pos.y - pos.height / 2
          const isCoordinator = isCoordinatorMember({ name: node.displayName, role: node.role })
          const maxChars = Math.max(8, Math.floor((pos.width - 54) / 7.2))
          const pillLabel =
            node.displayName.length > maxChars
              ? `${node.displayName.slice(0, maxChars - 1)}…`
              : node.displayName

          return (
            <g
              key={node.id}
              role="graphics-symbol"
              aria-current={isSelected ? 'true' : undefined}
              aria-label={`@${node.displayName} (${displayRole}, ${displayState})`}
              data-testid={`swarm-graph-node-${node.id}`}
              data-coord={isCoordinator ? 'true' : undefined}
              data-sending={node.id === sender ? 'true' : undefined}
              data-active={active ? 'true' : undefined}
              data-selected={isSelected ? 'true' : undefined}
              data-dimmed={dimmed ? 'true' : undefined}
              data-killed={node.killed ? 'true' : undefined}
              data-retired={node.retired === true ? 'true' : undefined}
              data-no-mention={node.postedWithoutMention ? 'true' : undefined}
              data-dragging={draggingNodeId === node.id ? 'true' : undefined}
              className={css['nodeGroup']}
              tabIndex={0}
              onMouseEnter={() => setHoveredNodeId(node.id)}
              onMouseLeave={() => setHoveredNodeId((prev) => (prev === node.id ? null : prev))}
              onFocus={() => setFocusedNodeId(node.id)}
              onBlur={() => setFocusedNodeId((prev) => (prev === node.id ? null : prev))}
              onPointerDown={(event) => handleNodePointerDown(node.id, event)}
              onClick={() => handleNodeClick(node.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelectNode(node.id)
                }
              }}
            >
              <title>{`@${node.displayName}`}</title>
              <rect
                x={rx}
                y={ry}
                width={pos.width}
                height={pos.height}
                rx={pos.height / 2}
                ry={pos.height / 2}
                className={css['nodePill']}
                strokeDasharray={
                  node.retired === true || node.postedWithoutMention ? '4 3' : undefined
                }
              />
              <MemberAvatarSvg
                memberRole={displayRole}
                name={node.displayName}
                x={rx + 6}
                y={pos.y - 12}
                size={24}
                killed={node.killed}
              />
              {(node.id === sender || recipients.has(node.id)) && (
                <NodeSignal key={currentPost?.seq} position={pos} sending={node.id === sender} />
              )}
              <text x={rx + 35} y={pos.y + 4} textAnchor="start" className={css['nodeLabel']}>
                {pillLabel}
              </text>
              <circle cx={rx + pos.width - 12} cy={pos.y} r={3.5} className={dotClass} />
            </g>
          )
        })}
      </svg>
      <CanvasZoomControls controls={zoomControls} t={t} />
    </div>
  )
})
