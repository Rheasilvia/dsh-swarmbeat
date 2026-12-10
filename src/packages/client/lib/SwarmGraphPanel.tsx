import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useMemo, useState } from 'react'
import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmProjectionSnapshot,
} from '../../protocol/index.ts'
import {
  computeReplayStepDelayMs,
  deriveGraphTimeline,
  formatDurationSpan,
  type GraphPacingMode,
  type GraphReplaySpeed,
  type GraphTimelineEdge,
  type GraphTimelineNode,
} from './graph-timeline.ts'
import type { SwarmLocaleKey } from './locales.ts'
import css from './SwarmGraphPanel.module.css'

export interface SwarmGraphPanelProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly t: Translate<SwarmLocaleKey>
  readonly onJumpToBoardSeq?: (seq: number) => void
  readonly onFilterBoardAgent?: (agent: string) => void
}

interface PositionedNode {
  readonly node: GraphTimelineNode
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface SelectedEdgeKey {
  readonly from: string
  readonly to: string
  readonly kind: 'mention' | 'all'
}

const SVG_WIDTH = 640
const SVG_HEIGHT = 340
const PILL_HEIGHT = 30

function computePillWidth(label: string): number {
  return Math.max(88, Math.min(176, 40 + label.length * 7.2))
}

function layoutNodes(nodes: readonly GraphTimelineNode[]): ReadonlyMap<string, PositionedNode> {
  const map = new Map<string, PositionedNode>()
  if (nodes.length === 0) return map
  const coordinator = nodes.find((n) => n.role === 'coordinator') ?? nodes[0]
  const others = nodes.filter((n) => n !== coordinator)

  if (coordinator !== undefined) {
    map.set(coordinator.id, {
      node: coordinator,
      x: SVG_WIDTH / 2,
      y: others.length === 0 ? SVG_HEIGHT / 2 : 62,
      width: computePillWidth(coordinator.id),
      height: PILL_HEIGHT,
    })
  }

  if (others.length === 1 && others[0] !== undefined) {
    map.set(others[0].id, {
      node: others[0],
      x: SVG_WIDTH / 2,
      y: 238,
      width: computePillWidth(others[0].id),
      height: PILL_HEIGHT,
    })
    return map
  }

  if (others.length === 2 && others[0] !== undefined && others[1] !== undefined) {
    map.set(others[0].id, {
      node: others[0],
      x: 150,
      y: 224,
      width: computePillWidth(others[0].id),
      height: PILL_HEIGHT,
    })
    map.set(others[1].id, {
      node: others[1],
      x: 490,
      y: 224,
      width: computePillWidth(others[1].id),
      height: PILL_HEIGHT,
    })
    return map
  }

  const cx = SVG_WIDTH / 2
  const cy = 188
  const rx = 220
  const ry = 104
  others.forEach((node, idx) => {
    const ratio = others.length === 1 ? 0.5 : idx / (others.length - 1)
    const angle = Math.PI * 0.92 - ratio * (Math.PI * 0.84)
    const x = cx + Math.cos(angle) * rx
    const y = cy + Math.sin(angle) * ry
    map.set(node.id, {
      node,
      x,
      y,
      width: computePillWidth(node.id),
      height: PILL_HEIGHT,
    })
  })
  return map
}

function boundaryIntersection(
  center: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  },
  target: { readonly x: number; readonly y: number },
  padding = 4,
): { readonly x: number; readonly y: number } {
  const dx = target.x - center.x
  const dy = target.y - center.y
  const halfW = center.width / 2 + padding
  const halfH = center.height / 2 + padding
  if (dx === 0 && dy === 0) return { x: center.x, y: center.y }
  const tx = dx !== 0 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY
  const ty = dy !== 0 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY
  const t = Math.min(tx, ty, 1)
  return {
    x: center.x + dx * t,
    y: center.y + dy * t,
  }
}

function formatEdgeGeometry(
  from: PositionedNode,
  to: PositionedNode,
  hasReciprocal: boolean,
): {
  readonly path: string
  readonly labelX: number
  readonly labelY: number
} {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const dist = Math.hypot(dx, dy) || 1
  const nx = -dy / dist
  const ny = dx / dist
  const offset = hasReciprocal ? 30 : 12
  const qx = (from.x + to.x) / 2 + nx * offset
  const qy = (from.y + to.y) / 2 + ny * offset
  const start = boundaryIntersection(from, { x: qx, y: qy }, 3)
  const end = boundaryIntersection(to, { x: qx, y: qy }, 5)
  const labelX = 0.25 * start.x + 0.5 * qx + 0.25 * end.x
  const labelY = 0.25 * start.y + 0.5 * qy + 0.25 * end.y
  return {
    path: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
    labelX,
    labelY,
  }
}

function summarizeInlineText(text: string, maxLen = 96): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1)}…`
}

export function SwarmGraphPanel({
  snapshot,
  messages,
  graph,
  t,
  onJumpToBoardSeq,
  onFilterBoardAgent,
}: SwarmGraphPanelProps) {
  const markerId = useId()
  const [live, setLive] = useState(true)
  const [scrubIndex, setScrubIndex] = useState<number>(messages.length)
  const [playing, setPlaying] = useState(false)
  const [hideInactive, setHideInactive] = useState(false)
  const [expandAll, setExpandAll] = useState(false)
  const [pacing, setPacing] = useState<GraphPacingMode>('even')
  const [speed, setSpeed] = useState<GraphReplaySpeed>(1)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedEdge, setSelectedEdge] = useState<SelectedEdgeKey | null>(null)

  const effectiveCursor = live
    ? messages.length
    : Math.max(0, Math.min(messages.length, scrubIndex))
  const isPlaying = playing && messages.length > 0 && effectiveCursor < messages.length

  useEffect(() => {
    if (!isPlaying) return
    const delay = computeReplayStepDelayMs(messages, effectiveCursor, pacing, speed)
    const timer = setTimeout(() => {
      const next = effectiveCursor + 1
      setScrubIndex(next)
      if (next >= messages.length) {
        setPlaying(false)
        setLive(true)
      }
    }, delay)

    return () => clearTimeout(timer)
  }, [effectiveCursor, isPlaying, messages, pacing, speed])

  const timeline = useMemo(
    () =>
      deriveGraphTimeline({
        snapshot,
        messages,
        fallbackGraph: graph,
        cursorIndex: effectiveCursor,
        hideInactive,
        expandAll,
      }),
    [effectiveCursor, expandAll, graph, hideInactive, messages, snapshot],
  )

  const layout = useMemo(() => layoutNodes(timeline.nodes), [timeline.nodes])

  const pairKeys = useMemo(
    () => new Set(timeline.edges.map((edge) => `${edge.from}\u0000${edge.to}`)),
    [timeline.edges],
  )

  const focusNodeId = hoveredNodeId ?? selectedNodeId
  const connectedToFocus = useMemo(() => {
    if (focusNodeId === null) return new Set<string>()
    const set = new Set<string>([focusNodeId])
    for (const edge of timeline.edges) {
      if (edge.from === focusNodeId) set.add(edge.to)
      if (edge.to === focusNodeId) set.add(edge.from)
    }
    return set
  }, [focusNodeId, timeline.edges])

  const previewPost = useMemo(() => {
    const visibleSlice = messages.slice(0, effectiveCursor)
    if (selectedEdge !== null) {
      const matchedEdge = timeline.edges.find(
        (edge) =>
          edge.from === selectedEdge.from &&
          edge.to === selectedEdge.to &&
          edge.kind === selectedEdge.kind,
      )
      if (matchedEdge !== undefined && matchedEdge.latestSeq > 0) {
        return visibleSlice.find((msg) => msg.seq === matchedEdge.latestSeq) ?? timeline.currentPost
      }
    }
    if (selectedNodeId !== null) {
      for (let idx = visibleSlice.length - 1; idx >= 0; idx -= 1) {
        const candidate = visibleSlice[idx]
        if (candidate !== undefined && candidate.agent.toLowerCase() === selectedNodeId) {
          return candidate
        }
      }
    }
    return timeline.currentPost
  }, [
    effectiveCursor,
    messages,
    selectedEdge,
    selectedNodeId,
    timeline.currentPost,
    timeline.edges,
  ])

  function handleToStart(): void {
    setPlaying(false)
    setLive(false)
    setScrubIndex(0)
  }

  function handlePrevStep(): void {
    setPlaying(false)
    setLive(false)
    setScrubIndex(Math.max(0, effectiveCursor - 1))
  }

  function handleTogglePlay(): void {
    if (messages.length === 0) return
    if (isPlaying) {
      setPlaying(false)
      return
    }
    if (effectiveCursor >= messages.length || live) {
      setLive(false)
      setScrubIndex(0)
    } else {
      setLive(false)
    }
    setPlaying(true)
  }

  function handleEdgeClick(edge: GraphTimelineEdge): void {
    setSelectedNodeId(null)
    setSelectedEdge((prev) =>
      prev !== null && prev.from === edge.from && prev.to === edge.to && prev.kind === edge.kind
        ? null
        : { from: edge.from, to: edge.to, kind: edge.kind },
    )
  }

  function handleNodeSelect(nodeId: string): void {
    setSelectedEdge(null)
    setSelectedNodeId((prev) => (prev === nodeId ? null : nodeId))
  }

  const durationText = formatDurationSpan(timeline.spanMs)
  const countPrefix =
    live || effectiveCursor === timeline.totalPosts
      ? String(timeline.visiblePostCount)
      : `${String(timeline.visiblePostCount)}/${String(timeline.totalPosts)}`

  const targetAgent = selectedNodeId ?? previewPost?.agent ?? null

  return (
    <div className={css['root']} data-testid="swarm-graph-panel">
      <div className={css['transportBar']}>
        <button
          type="button"
          className={css['transportBtn']}
          aria-label={t('graph.toStart')}
          title={t('graph.toStart')}
          disabled={effectiveCursor === 0}
          onClick={handleToStart}
        >
          <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 2.5v7M9.5 2.5 4.5 6l5 3.5V2.5Z" fill="currentColor" />
          </svg>
        </button>

        <button
          type="button"
          className={css['transportBtn']}
          aria-label={t('graph.prevStep')}
          title={t('graph.prevStep')}
          disabled={effectiveCursor === 0}
          onClick={handlePrevStep}
        >
          <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M7.5 2.5 3.5 6l4 3.5"
              stroke="currentColor"
              strokeWidth={1.5}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        <button
          type="button"
          className={css['transportBtn']}
          aria-label={isPlaying ? t('graph.pause') : t('graph.play')}
          title={isPlaying ? t('graph.pause') : t('graph.play')}
          disabled={messages.length === 0}
          onClick={handleTogglePlay}
        >
          {isPlaying ? (
            <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <rect x={2.5} y={2.5} width={2.5} height={7} fill="currentColor" />
              <rect x={7} y={2.5} width={2.5} height={7} fill="currentColor" />
            </svg>
          ) : (
            <svg width={12} height={12} viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M3 2.3 9.5 6 3 9.7V2.3Z" fill="currentColor" />
            </svg>
          )}
        </button>

        <input
          type="range"
          data-testid="swarm-graph-scrubber"
          className={css['scrubber']}
          aria-label={t('graph.scrubberLabel')}
          min={0}
          max={Math.max(0, messages.length)}
          value={effectiveCursor}
          onChange={(event) => {
            setPlaying(false)
            setLive(false)
            setScrubIndex(Number(event.target.value))
          }}
        />

        <button
          type="button"
          data-testid="swarm-graph-live"
          className={css['liveBtn']}
          aria-pressed={live}
          onClick={() => {
            setPlaying(false)
            setLive(true)
          }}
        >
          <span className={css['liveDot']} aria-hidden="true" />
          <span>{t('graph.live')}</span>
        </button>
      </div>

      <div className={css['controlsRow']}>
        <span className={css['statsText']} data-testid="swarm-graph-stats">
          {`${countPrefix} ${t('graph.postsOver')} ${durationText}`}
        </span>

        <div className={css['controlsGroup']}>
          <button
            type="button"
            role="switch"
            aria-checked={hideInactive}
            data-testid="swarm-graph-hide-inactive"
            className={css['switchBtn']}
            onClick={() => setHideInactive((prev) => !prev)}
          >
            <span className={css['switchTrack']} aria-hidden="true">
              <span className={css['switchThumb']} />
            </span>
            <span>{t('graph.hideInactive')}</span>
          </button>

          <button
            type="button"
            role="switch"
            aria-checked={expandAll}
            data-testid="swarm-graph-expand-all"
            className={css['switchBtn']}
            onClick={() => setExpandAll((prev) => !prev)}
          >
            <span className={css['switchTrack']} aria-hidden="true">
              <span className={css['switchThumb']} />
            </span>
            <span>{t('graph.expandAll')}</span>
          </button>

          <select
            aria-label={t('graph.pacingLabel')}
            className={css['miniSelect']}
            value={pacing}
            onChange={(event) => setPacing(event.target.value as GraphPacingMode)}
          >
            <option value="even">{t('graph.pacingEven')}</option>
            <option value="realtime">{t('graph.pacingRealtime')}</option>
          </select>

          <select
            aria-label={t('graph.speedLabel')}
            className={css['miniSelect']}
            value={String(speed)}
            onChange={(event) => setSpeed(Number(event.target.value) as GraphReplaySpeed)}
          >
            <option value="0.5">0.5x</option>
            <option value="1">1x</option>
            <option value="2">2x</option>
            <option value="4">4x</option>
          </select>
        </div>
      </div>

      {timeline.nodes.length === 0 ? (
        <div className={css['previewEmpty']}>{t('graph.empty')}</div>
      ) : (
        <div className={css['canvasWrap']}>
          <svg viewBox={`0 0 ${String(SVG_WIDTH)} ${String(SVG_HEIGHT)}`} className={css['svg']}>
            <defs>
              <marker
                id={`${markerId}-mention`}
                markerWidth={7}
                markerHeight={7}
                refX={5.5}
                refY={3.5}
                orient="auto"
              >
                <path
                  d="M0.5,0.5 L6.5,3.5 L0.5,6.5 z"
                  fill="var(--dsw-alias-label-tertiary, #94a3b8)"
                />
              </marker>
              <marker
                id={`${markerId}-active`}
                markerWidth={7}
                markerHeight={7}
                refX={5.5}
                refY={3.5}
                orient="auto"
              >
                <path
                  d="M0.5,0.5 L6.5,3.5 L0.5,6.5 z"
                  fill="var(--dsw-alias-state-business-primary, #4d6bfe)"
                />
              </marker>
            </defs>

            {timeline.edges.map((edge) => {
              const fromPos = layout.get(edge.from)
              const toPos = layout.get(edge.to)
              if (fromPos === undefined || toPos === undefined) return null
              const hasReciprocal = pairKeys.has(`${edge.to}\u0000${edge.from}`)
              const geom = formatEdgeGeometry(fromPos, toPos, hasReciprocal)
              const isSelectedEdge =
                selectedEdge !== null &&
                selectedEdge.from === edge.from &&
                selectedEdge.to === edge.to &&
                selectedEdge.kind === edge.kind
              const isFocusActive =
                isSelectedEdge ||
                (focusNodeId !== null && (edge.from === focusNodeId || edge.to === focusNodeId))
              const dimmed =
                (focusNodeId !== null && !isFocusActive) ||
                (selectedEdge !== null && !isSelectedEdge)
              const showCount = edge.count > 1 || isFocusActive

              return (
                <g
                  key={`${edge.from}->${edge.to}:${edge.kind}`}
                  className={css['edgeGroup']}
                  data-kind={edge.kind}
                  data-active={isFocusActive ? 'true' : undefined}
                  data-dimmed={dimmed ? 'true' : undefined}
                  data-testid={`swarm-graph-edge-${edge.from}-${edge.to}`}
                  onClick={() => handleEdgeClick(edge)}
                >
                  <path
                    d={geom.path}
                    className={css['edgePath']}
                    strokeWidth={1.25 + Math.min(2.6, (edge.count - 1) * 0.55)}
                    strokeDasharray={edge.kind === 'all' ? '5 4' : undefined}
                    markerEnd={
                      isFocusActive || edge.kind === 'all'
                        ? `url(#${markerId}-active)`
                        : `url(#${markerId}-mention)`
                    }
                  />
                  {showCount ? (
                    <>
                      <circle
                        cx={geom.labelX}
                        cy={geom.labelY}
                        r={9}
                        className={css['edgeLabelBg']}
                      />
                      <text
                        x={geom.labelX}
                        y={geom.labelY + 3.5}
                        textAnchor="middle"
                        className={css['edgeLabel']}
                      >
                        {String(edge.count)}
                      </text>
                    </>
                  ) : null}
                </g>
              )
            })}

            {timeline.nodes.map((node) => {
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
              const dotClass = node.killed
                ? css['nodeDotKilled']
                : node.finished
                  ? css['nodeDotDone']
                  : node.state === 'working'
                    ? css['nodeDotWorking']
                    : css['nodeDotWaiting']
              const rx = pos.x - pos.width / 2
              const ry = pos.y - pos.height / 2

              return (
                <g
                  key={node.id}
                  role="graphics-symbol"
                  aria-label={`@${node.id} (${node.role}, ${node.state})`}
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
                  onClick={() => handleNodeSelect(node.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      handleNodeSelect(node.id)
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
                  <text x={rx + 25} y={pos.y + 4} textAnchor="start" className={css['nodeLabel']}>
                    {node.id}
                  </text>
                </g>
              )
            })}
          </svg>
        </div>
      )}

      <div className={css['previewBar']} data-testid="swarm-graph-preview">
        {previewPost !== null ? (
          <>
            <span className={css['previewMeta']}>
              {`#${String(previewPost.seq)} @${previewPost.agent}`}
            </span>
            <span className={css['previewText']}>{summarizeInlineText(previewPost.text)}</span>
            {onFilterBoardAgent !== undefined && targetAgent !== null ? (
              <button
                type="button"
                data-testid="swarm-graph-filter-agent"
                className={css['filterAgentButton']}
                onClick={() => onFilterBoardAgent(targetAgent)}
              >
                {`${t('graph.filterAgent')} @${targetAgent}`}
              </button>
            ) : null}
            {onJumpToBoardSeq !== undefined ? (
              <button
                type="button"
                className={css['jumpButton']}
                onClick={() => onJumpToBoardSeq(previewPost.seq)}
              >
                {`${t('board.jumpTo')} #${String(previewPost.seq)}`}
              </button>
            ) : null}
          </>
        ) : (
          <span className={css['previewEmpty']}>{t('graph.noPreview')}</span>
        )}
      </div>

      <footer className={css['legendBar']}>
        <div className={css['legendItems']}>
          <span className={css['legendItem']}>{`→ ${t('graph.legendMention')}`}</span>
          <span className={css['legendItem']}>
            <span className={css['legendDashedLine']} aria-hidden="true" />
            <span>{t('graph.legendAll')}</span>
          </span>
          <span className={css['legendItem']}>
            <span className={css['legendDashedPill']} aria-hidden="true" />
            <span>{t('graph.legendNoMention')}</span>
          </span>
        </div>

        {timeline.allBroadcastCount > 0 ? (
          <div className={css['allSummaryRow']}>
            <button
              type="button"
              data-testid="swarm-graph-all-badge"
              className={css['allBadge']}
              aria-pressed={expandAll}
              onClick={() => setExpandAll((prev) => !prev)}
            >
              {`@all ${String(timeline.allBroadcastCount)}`}
            </button>
            <span>{t('graph.allBadgeHint')}</span>
          </div>
        ) : null}
      </footer>
    </div>
  )
}
