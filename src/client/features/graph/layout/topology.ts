import type { Point2D, ViewBoxRect } from '@client/domain/canvas-viewport'
import { colorScaleForMember } from '@client/domain/member-display'
import type { GraphTimelineNode } from '@client/features/graph/replay/timeline'

export type { Point2D, ViewBoxRect } from '@client/domain/canvas-viewport'

export const GRAPH_PILL_HEIGHT = 36
const DUAL_RING_MAX_SINGLE = 6

export interface SectorArc {
  readonly id: string
  readonly label: string
  readonly startAngle: number
  readonly endAngle: number
  readonly innerR: number
  readonly outerR: number
  readonly color: string
  readonly isFullCircle: boolean
}

export interface PositionedGraphNode {
  readonly node: GraphTimelineNode
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly ring: number
}

export interface LayoutResult {
  readonly positions: ReadonlyMap<string, PositionedGraphNode>
  readonly viewBox: ViewBoxRect
  readonly sectors: readonly SectorArc[]
  readonly outerRingR: number
}

interface SectorGroup {
  readonly id: string
  readonly label: string
  readonly nodes: GraphTimelineNode[]
}

export function computePillWidth(label: string): number {
  return Math.max(110, Math.min(196, 62 + label.length * 7.2))
}

function applyOffset(
  id: string,
  baseX: number,
  baseY: number,
  offsets: Readonly<Record<string, Point2D>>,
): Point2D {
  const delta = offsets[id]
  if (delta === undefined) return { x: baseX, y: baseY }
  return { x: baseX + delta.x, y: baseY + delta.y }
}

function maxPillWidth(nodes: readonly GraphTimelineNode[]): number {
  let maxW = 110
  for (const node of nodes) {
    maxW = Math.max(maxW, computePillWidth(node.displayName))
  }
  return maxW
}

function computeDynamicViewBox(
  positions: ReadonlyMap<string, PositionedGraphNode>,
  sectors: readonly SectorArc[],
  minHalfW: number,
  minHalfH: number,
): ViewBoxRect {
  let minX = -minHalfW
  let maxX = minHalfW
  let minY = -minHalfH
  let maxY = minHalfH
  const nodeMargin = 32
  for (const pos of positions.values()) {
    minX = Math.min(minX, pos.x - pos.width / 2 - nodeMargin)
    maxX = Math.max(maxX, pos.x + pos.width / 2 + nodeMargin)
    minY = Math.min(minY, pos.y - pos.height / 2 - nodeMargin)
    maxY = Math.max(maxY, pos.y + pos.height / 2 + nodeMargin)
  }
  const sectorMargin = 18
  for (const sector of sectors) {
    const labelAngle = sector.isFullCircle
      ? -Math.PI / 2
      : (sector.startAngle + sector.endAngle) / 2
    const labelR = sector.outerR - 11
    const lx = Math.cos(labelAngle) * labelR
    const ly = Math.sin(labelAngle) * labelR
    const halfLabelW = sector.label.length * 3.8 + 8
    minX = Math.min(minX, -sector.outerR - sectorMargin, lx - halfLabelW)
    maxX = Math.max(maxX, sector.outerR + sectorMargin, lx + halfLabelW)
    minY = Math.min(minY, -sector.outerR - sectorMargin, ly - 14)
    maxY = Math.max(maxY, sector.outerR + sectorMargin, ly + 10)
  }
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  }
}

function placeArcNodes(
  list: readonly GraphTimelineNode[],
  startAngle: number,
  span: number,
  radius: number,
  ring: number,
  offsets: Readonly<Record<string, Point2D>>,
  positions: Map<string, PositionedGraphNode>,
  fractionAt: (idx: number, count: number) => number = (idx, count) => (idx + 0.5) / count,
): void {
  list.forEach((node, idx) => {
    const angle = startAngle + fractionAt(idx, list.length) * span
    const pt = applyOffset(node.id, Math.cos(angle) * radius, Math.sin(angle) * radius, offsets)
    positions.set(node.id, {
      node,
      x: pt.x,
      y: pt.y,
      width: computePillWidth(node.displayName),
      height: GRAPH_PILL_HEIGHT,
      ring,
    })
  })
}

export function describeSectorPath(sector: SectorArc): string {
  const x0 = Math.cos(sector.startAngle) * sector.outerR
  const y0 = Math.sin(sector.startAngle) * sector.outerR
  const x1 = Math.cos(sector.endAngle) * sector.outerR
  const y1 = Math.sin(sector.endAngle) * sector.outerR
  const x2 = Math.cos(sector.endAngle) * sector.innerR
  const y2 = Math.sin(sector.endAngle) * sector.innerR
  const x3 = Math.cos(sector.startAngle) * sector.innerR
  const y3 = Math.sin(sector.startAngle) * sector.innerR
  const large = sector.endAngle - sector.startAngle > Math.PI ? 1 : 0
  return [
    `M ${x0.toFixed(1)} ${y0.toFixed(1)}`,
    `A ${sector.outerR.toFixed(1)} ${sector.outerR.toFixed(1)} 0 ${String(large)} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`,
    `L ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    `A ${sector.innerR.toFixed(1)} ${sector.innerR.toFixed(1)} 0 ${String(large)} 0 ${x3.toFixed(1)} ${y3.toFixed(1)}`,
    'Z',
  ].join(' ')
}

export function describeFullAnnulusPath(innerR: number, outerR: number): string {
  const rOut = outerR.toFixed(1)
  const rIn = innerR.toFixed(1)
  return [
    `M ${rOut} 0`,
    `A ${rOut} ${rOut} 0 1 0 -${rOut} 0`,
    `A ${rOut} ${rOut} 0 1 0 ${rOut} 0`,
    `M ${rIn} 0`,
    `A ${rIn} ${rIn} 0 1 1 -${rIn} 0`,
    `A ${rIn} ${rIn} 0 1 1 ${rIn} 0`,
    'Z',
  ].join(' ')
}

export function layoutNodes(
  nodes: readonly GraphTimelineNode[],
  offsets: Readonly<Record<string, Point2D>> = {},
): LayoutResult {
  const positions = new Map<string, PositionedGraphNode>()
  if (nodes.length === 0) {
    return {
      positions,
      viewBox: { x: -320, y: -180, width: 640, height: 360 },
      sectors: [],
      outerRingR: 160,
    }
  }

  const coordinator = nodes.find((n) => n.role === 'coordinator') ?? nodes[0]
  const others = nodes.filter((n) => n !== coordinator)

  let coordHalfW = 55
  if (coordinator !== undefined) {
    const coordW = computePillWidth(coordinator.displayName)
    coordHalfW = coordW / 2
    const pt = applyOffset(coordinator.id, 0, 0, offsets)
    positions.set(coordinator.id, {
      node: coordinator,
      x: pt.x,
      y: pt.y,
      width: coordW,
      height: GRAPH_PILL_HEIGHT,
      ring: 0,
    })
  }

  if (others.length === 0) {
    return {
      positions,
      viewBox: computeDynamicViewBox(positions, [], 240, 140),
      sectors: [],
      outerRingR: 140,
    }
  }

  const groupsMap = new Map<string, SectorGroup>()
  for (const node of others) {
    const id = node.workstreamId ?? `ch-${node.channel}`
    const label = node.workstreamLabel ?? `#${node.channel}`
    const existing = groupsMap.get(id)
    if (existing !== undefined) {
      existing.nodes.push(node)
    } else {
      groupsMap.set(id, { id, label, nodes: [node] })
    }
  }

  const entries = [...groupsMap.values()]
  const isSingleSector = entries.length === 1
  const wedgeGap = entries.length > 1 ? Math.min(0.16, Math.PI / entries.length) : 0
  const availableAngle = Math.PI * 2 - wedgeGap * entries.length
  const maxW = maxPillWidth(others)
  const hasBigSector = entries.some((entry) => entry.nodes.length > DUAL_RING_MAX_SINGLE)
  const effectiveRingCount = entries.reduce(
    (sum, entry) =>
      sum +
      (entry.nodes.length > DUAL_RING_MAX_SINGLE
        ? Math.ceil(entry.nodes.length / 2)
        : entry.nodes.length),
    0,
  )
  const baseR = Math.max(
    175,
    coordHalfW + maxW / 2 + 40,
    (effectiveRingCount * (maxW + 26)) / (2 * Math.PI),
  )
  const innerArcR = baseR
  const outerArcR = hasBigSector ? baseR + 84 : baseR

  const sectors: SectorArc[] = []
  let cursorAngle = -Math.PI / 2

  for (const entry of entries) {
    const list = entry.nodes
    const span = availableAngle * (list.length / others.length)
    const startAngle = cursorAngle
    const endAngle = cursorAngle + span
    const isDualRing = list.length > DUAL_RING_MAX_SINGLE
    sectors.push({
      id: entry.id,
      label: entry.label,
      startAngle,
      endAngle,
      innerR: Math.max(92, innerArcR - 46),
      outerR: (isDualRing ? outerArcR : innerArcR) + 50,
      color: colorScaleForMember(entry.label).accent,
      isFullCircle: isSingleSector,
    })

    if (isDualRing) {
      const innerCount = Math.ceil(list.length / 2)
      const innerList = list.slice(0, innerCount)
      const outerList = list.slice(innerCount)
      const sameArcCount = outerList.length === innerList.length
      const innerFraction =
        !isSingleSector && sameArcCount
          ? (idx: number, count: number) => (idx + 0.25) / count
          : undefined
      const outerFraction = isSingleSector
        ? sameArcCount
          ? (idx: number, count: number) => ((idx + 1) % count) / count
          : undefined
        : sameArcCount
          ? (idx: number, count: number) => (idx + 0.75) / count
          : undefined
      placeArcNodes(innerList, startAngle, span, innerArcR, 1, offsets, positions, innerFraction)
      placeArcNodes(outerList, startAngle, span, outerArcR, 2, offsets, positions, outerFraction)
    } else {
      placeArcNodes(list, startAngle, span, innerArcR, 1, offsets, positions)
    }

    cursorAngle = endAngle + wedgeGap
  }

  return {
    positions,
    viewBox: computeDynamicViewBox(positions, sectors, outerArcR + 54, outerArcR + 54),
    sectors,
    outerRingR: outerArcR,
  }
}
