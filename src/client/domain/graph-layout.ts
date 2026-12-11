import type { GraphTimelineNode } from './graph-timeline.ts'

export const GRAPH_SVG_WIDTH = 640
export const GRAPH_SVG_HEIGHT = 340
export const GRAPH_PILL_HEIGHT = 30

export interface PositionedGraphNode {
  readonly node: GraphTimelineNode
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface GraphEdgeGeometry {
  readonly path: string
  readonly labelX: number
  readonly labelY: number
}

export function computePillWidth(label: string): number {
  return Math.max(88, Math.min(176, 40 + label.length * 7.2))
}

export function layoutNodes(
  nodes: readonly GraphTimelineNode[],
): ReadonlyMap<string, PositionedGraphNode> {
  const map = new Map<string, PositionedGraphNode>()
  if (nodes.length === 0) return map
  const coordinator = nodes.find((n) => n.role === 'coordinator') ?? nodes[0]
  const others = nodes.filter((n) => n !== coordinator)

  if (coordinator !== undefined) {
    map.set(coordinator.id, {
      node: coordinator,
      x: GRAPH_SVG_WIDTH / 2,
      y: others.length === 0 ? GRAPH_SVG_HEIGHT / 2 : 62,
      width: computePillWidth(coordinator.displayName),
      height: GRAPH_PILL_HEIGHT,
    })
  }

  if (others.length === 1 && others[0] !== undefined) {
    map.set(others[0].id, {
      node: others[0],
      x: GRAPH_SVG_WIDTH / 2,
      y: 238,
      width: computePillWidth(others[0].displayName),
      height: GRAPH_PILL_HEIGHT,
    })
    return map
  }

  if (others.length === 2 && others[0] !== undefined && others[1] !== undefined) {
    map.set(others[0].id, {
      node: others[0],
      x: 150,
      y: 224,
      width: computePillWidth(others[0].displayName),
      height: GRAPH_PILL_HEIGHT,
    })
    map.set(others[1].id, {
      node: others[1],
      x: 490,
      y: 224,
      width: computePillWidth(others[1].displayName),
      height: GRAPH_PILL_HEIGHT,
    })
    return map
  }

  const cx = GRAPH_SVG_WIDTH / 2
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
      width: computePillWidth(node.displayName),
      height: GRAPH_PILL_HEIGHT,
    })
  })
  return map
}

export function boundaryIntersection(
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

export function formatEdgeGeometry(
  from: PositionedGraphNode,
  to: PositionedGraphNode,
  hasReciprocal: boolean,
): GraphEdgeGeometry {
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
