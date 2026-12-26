import type { Point2D, PositionedGraphNode } from './topology.ts'
import type { GraphTimelineEdge } from '@client/features/graph/replay/timeline'

export interface RoutedEdge {
  readonly edge: GraphTimelineEdge
  readonly path: string
  readonly labelX: number
  readonly labelY: number
  readonly bowedOutward: boolean
}

function boundaryIntersection(
  center: {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  },
  target: Point2D,
  padding = 4,
): Point2D {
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

function segmentMinDistance(a: Point2D, b: Point2D, c: Point2D): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const lenSq = abx * abx + aby * aby
  if (lenSq === 0) return Math.hypot(c.x - a.x, c.y - a.y)
  const t = Math.max(0, Math.min(1, ((c.x - a.x) * abx + (c.y - a.y) * aby) / lenSq))
  const px = a.x + t * abx
  const py = a.y + t * aby
  return Math.hypot(c.x - px, c.y - py)
}

export function routeEdges(
  positions: ReadonlyMap<string, PositionedGraphNode>,
  edges: readonly GraphTimelineEdge[],
  coordinatorId: string | undefined,
  outerRingR: number,
): readonly RoutedEdge[] {
  const pairKeys = new Set(edges.map((e) => `${e.from}\u0000${e.to}`))
  const coordPos = coordinatorId !== undefined ? positions.get(coordinatorId) : undefined
  const coordIncidents = new Map<string, number>()

  if (coordPos !== undefined) {
    const connectedPeers: Array<{ readonly key: string; readonly angle: number }> = []
    for (const edge of edges) {
      if (edge.from === coordinatorId || edge.to === coordinatorId) {
        const peerId = edge.from === coordinatorId ? edge.to : edge.from
        const peerPos = positions.get(peerId)
        if (peerPos !== undefined) {
          const angle = Math.atan2(peerPos.y - coordPos.y, peerPos.x - coordPos.x)
          connectedPeers.push({
            key: `${edge.from}\u0000${edge.to}\u0000${edge.kind}`,
            angle,
          })
        }
      }
    }
    connectedPeers.sort((a, b) =>
      a.angle !== b.angle ? a.angle - b.angle : a.key.localeCompare(b.key),
    )
    const count = connectedPeers.length
    connectedPeers.forEach((item, idx) => {
      const spread = count <= 1 ? 0 : (idx - (count - 1) / 2) * 0.14
      coordIncidents.set(item.key, spread)
    })
  }

  let maxNodeR = outerRingR
  if (coordPos !== undefined) {
    for (const pos of positions.values()) {
      maxNodeR = Math.max(maxNodeR, Math.hypot(pos.x - coordPos.x, pos.y - coordPos.y))
    }
  }

  const results: RoutedEdge[] = []
  for (const edge of edges) {
    const fromPos = positions.get(edge.from)
    const toPos = positions.get(edge.to)
    if (fromPos === undefined || toPos === undefined) continue

    const hasReciprocal = pairKeys.has(`${edge.to}\u0000${edge.from}`)
    const edgeKey = `${edge.from}\u0000${edge.to}\u0000${edge.kind}`
    const touchesCoord =
      coordinatorId !== undefined && (edge.from === coordinatorId || edge.to === coordinatorId)

    const dx = toPos.x - fromPos.x
    const dy = toPos.y - fromPos.y
    const dist = Math.hypot(dx, dy) || 1
    const nx = -dy / dist
    const ny = dx / dist

    let qx: number
    let qy: number
    let bowedOutward = false

    if (touchesCoord || coordPos === undefined) {
      const offset = hasReciprocal ? 22 : 10
      const spread = coordIncidents.get(edgeKey) ?? 0
      qx = (fromPos.x + toPos.x) / 2 + nx * (offset + spread * 26)
      qy = (fromPos.y + toPos.y) / 2 + ny * (offset + spread * 26)
    } else {
      const safeRadius = Math.hypot(coordPos.width / 2, coordPos.height / 2) + 36
      const clearance = segmentMinDistance(fromPos, toPos, coordPos)

      if (clearance < safeRadius) {
        bowedOutward = true
        const midX = (fromPos.x + toPos.x) / 2 - coordPos.x
        const midY = (fromPos.y + toPos.y) / 2 - coordPos.y
        const midLen = Math.hypot(midX, midY)
        let dirX: number
        let dirY: number
        if (midLen > 12) {
          dirX = midX / midLen
          dirY = midY / midLen
        } else {
          const sign = edge.from < edge.to ? 1 : -1
          dirX = (-dy / dist) * sign
          dirY = (dx / dist) * sign
        }
        const pushR = Math.max(outerRingR + 72, maxNodeR + 62)
        const recShift = hasReciprocal ? 18 : 0
        qx = coordPos.x + dirX * pushR + nx * recShift
        qy = coordPos.y + dirY * pushR + ny * recShift
      } else {
        const recShift = hasReciprocal ? 24 : 16
        qx = (fromPos.x + toPos.x) / 2 + nx * recShift
        qy = (fromPos.y + toPos.y) / 2 + ny * recShift
      }
    }

    let startAnchor: Point2D = { x: qx, y: qy }
    let endAnchor: Point2D = { x: qx, y: qy }
    if (touchesCoord && coordPos !== undefined) {
      const spread = coordIncidents.get(edgeKey) ?? 0
      const peerPos = edge.from === coordinatorId ? toPos : fromPos
      const baseAngle = Math.atan2(peerPos.y - coordPos.y, peerPos.x - coordPos.x)
      const portAngle = baseAngle + spread
      const portTarget = {
        x: coordPos.x + Math.cos(portAngle) * 140,
        y: coordPos.y + Math.sin(portAngle) * 140,
      }
      if (edge.from === coordinatorId) {
        startAnchor = portTarget
      } else {
        endAnchor = portTarget
      }
    }

    const start = boundaryIntersection(fromPos, startAnchor, 3)
    const end = boundaryIntersection(toPos, endAnchor, 5)
    const t = hasReciprocal ? 0.36 : 0.5
    const oneMinusT = 1 - t
    const labelX = oneMinusT * oneMinusT * start.x + 2 * oneMinusT * t * qx + t * t * end.x
    const labelY = oneMinusT * oneMinusT * start.y + 2 * oneMinusT * t * qy + t * t * end.y

    results.push({
      edge,
      path: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
      labelX,
      labelY,
      bowedOutward,
    })
  }

  return results
}
