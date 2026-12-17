import { memo, useId, useMemo, useState, type CSSProperties } from 'react'
import { resolveMemberDisplayRole, resolveMemberDisplayState } from '@client/domain/member-display'
import { EdgeSignal, NodeSignal } from './GraphMessageSignal.tsx'
import signal from './GraphMessageSignal.module.css'
import css from './SwarmGraphCanvas.module.css'
import { formatEdgeGeometry, GRAPH_SVG_HEIGHT, GRAPH_SVG_WIDTH, layoutNodes } from './layout.ts'
import type { GraphTimelineEdge, GraphTimelineNode, GraphTimelineSnapshot } from './timeline.ts'
import type { SelectedGraphEdgeKey } from './useGraphReplay.ts'

export interface SwarmGraphCanvasProps {
  readonly timeline: GraphTimelineSnapshot
  readonly signalDurationMs: number
  readonly paused: boolean
  readonly fast: boolean
  readonly selectedNodeId: string | null
  readonly selectedEdge: SelectedGraphEdgeKey | null
  readonly canvasLabel: string
  readonly edgeLabelPrefix: string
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
  if (displayState === 'killed') return css['nodeDotKilled']
  if (displayState === 'done') return css['nodeDotDone']
  if (displayState === 'paused') return css['nodeDotPaused']
  if (displayState === 'working') return css['nodeDotWorking']
  return css['nodeDotWaiting']
}

export const SwarmGraphCanvas = memo(function SwarmGraphCanvas({
  timeline: { nodes, edges, currentPost },
  signalDurationMs,
  paused,
  fast,
  selectedNodeId,
  selectedEdge,
  canvasLabel,
  edgeLabelPrefix,
  onSelectNode,
  onSelectEdge,
}: SwarmGraphCanvasProps) {
  const markerId = useId()
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)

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
  const layout = useMemo(() => layoutNodes(nodes), [nodes])
  const pairKeys = useMemo(
    () => new Set(edges.map((edge) => `${edge.from}\u0000${edge.to}`)),
    [edges],
  )
  const displayNames = useMemo(
    () => new Map(nodes.map((node) => [node.id, node.displayName])),
    [nodes],
  )

  const focusNodeId = hoveredNodeId ?? selectedNodeId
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
        aria-label={canvasLabel}
        viewBox={`0 0 ${String(GRAPH_SVG_WIDTH)} ${String(GRAPH_SVG_HEIGHT)}`}
        className={`${css['svg']} ${signal['canvas']}`}
        data-paused={paused || undefined}
        data-fast={fast || undefined}
        style={{ '--signal-duration': `${String(signalDurationMs)}ms` } as CSSProperties}
      >
        <title>{canvasLabel}</title>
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

        {edges.map((edge) => {
          const fromPos = layout.get(edge.from)
          const toPos = layout.get(edge.to)
          if (fromPos === undefined || toPos === undefined) return null
          const hasReciprocal = pairKeys.has(`${edge.to}\u0000${edge.from}`)
          const geom = formatEdgeGeometry(fromPos, toPos, hasReciprocal)
          const carrying = currentEdges.has(edge)
          const strokeWidth = 1.25 + Math.min(2.6, (edge.count - 1) * 0.55)
          const isSelectedEdge =
            selectedEdge !== null &&
            selectedEdge.from === edge.from &&
            selectedEdge.to === edge.to &&
            selectedEdge.kind === edge.kind
          const isFocusActive =
            isSelectedEdge ||
            (focusNodeId !== null && (edge.from === focusNodeId || edge.to === focusNodeId))
          const dimmed =
            (focusNodeId !== null && !isFocusActive) || (selectedEdge !== null && !isSelectedEdge)
          const showCount = edge.count > 1 || isFocusActive
          const fromLabel = displayNames.get(edge.from) ?? edge.from
          const toLabel = displayNames.get(edge.to) ?? edge.to

          return (
            <g
              key={`${edge.from}->${edge.to}:${edge.kind}`}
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
          const pos = layout.get(node.id)
          if (pos === undefined) return null
          const active =
            focusNodeId !== null
              ? connectedToFocus.has(node.id)
              : selectedEdge !== null
                ? selectedEdge.from === node.id || selectedEdge.to === node.id
                : false
          const dimmed = (focusNodeId !== null && !active) || (selectedEdge !== null && !active)
          const isSelected = selectedNodeId === node.id
          const dotClass = dotClassForNode(node)
          const rx = pos.x - pos.width / 2
          const ry = pos.y - pos.height / 2

          return (
            <g
              key={node.id}
              role="graphics-symbol"
              aria-current={isSelected ? 'true' : undefined}
              aria-label={`@${node.displayName} (${resolveMemberDisplayRole({ name: node.displayName, role: node.role })}, ${resolveMemberDisplayState(node)})`}
              data-testid={`swarm-graph-node-${node.id}`}
              data-active={active ? 'true' : undefined}
              data-selected={isSelected ? 'true' : undefined}
              data-dimmed={dimmed ? 'true' : undefined}
              data-killed={node.killed ? 'true' : undefined}
              data-no-mention={node.postedWithoutMention ? 'true' : undefined}
              className={css['nodeGroup']}
              tabIndex={0}
              onMouseEnter={() => setHoveredNodeId(node.id)}
              onMouseLeave={() => setHoveredNodeId(null)}
              onFocus={() => setHoveredNodeId(node.id)}
              onBlur={() => setHoveredNodeId(null)}
              onClick={() => onSelectNode(node.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelectNode(node.id)
                }
              }}
            >
              <rect
                x={rx}
                y={ry}
                width={pos.width}
                height={pos.height}
                rx={pos.height / 2}
                ry={pos.height / 2}
                className={css['nodePill']}
                strokeDasharray={node.postedWithoutMention ? '4 3' : undefined}
              />
              <circle cx={rx + 15} cy={pos.y} r={3.5} className={dotClass} />
              {(node.id === sender || recipients.has(node.id)) && (
                <NodeSignal key={currentPost?.seq} position={pos} sending={node.id === sender} />
              )}
              <text x={rx + 25} y={pos.y + 4} textAnchor="start" className={css['nodeLabel']}>
                {node.displayName}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
})
