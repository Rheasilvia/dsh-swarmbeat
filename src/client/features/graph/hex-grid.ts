import type { HiveGroup } from './hive-layout.ts'
import type { Point2D, ViewBoxRect } from './topology-layout.ts'

export interface HexTile {
  readonly group: HiveGroup
  readonly cx: number
  readonly cy: number
  readonly radius: number
  readonly points: string
}

export interface HiveGridResult {
  readonly tiles: readonly HexTile[]
  readonly coordinatorPoint: Point2D
  readonly viewBox: ViewBoxRect
}

export function hexPoints(cx: number, cy: number, radius: number): string {
  const pts: string[] = []
  for (let i = 0; i < 6; i += 1) {
    const angle = (60 * i * Math.PI) / 180
    const px = cx + radius * Math.cos(angle)
    const py = cy + radius * Math.sin(angle)
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`)
  }
  return pts.join(' ')
}

function axialToPixel(q: number, r: number, radius: number): Point2D {
  const gap = 1.07
  return {
    x: radius * gap * 1.5 * q,
    y: radius * gap * Math.sqrt(3) * (r + q / 2),
  }
}

const SPIRAL_DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
]

function generateSpiralCoords(count: number): readonly (readonly [number, number])[] {
  const coords: Array<readonly [number, number]> = []
  let ring = 1
  while (coords.length < count) {
    let q = 0
    let r = -ring
    for (const [dq, dr] of SPIRAL_DIRS) {
      for (let step = 0; step < ring; step += 1) {
        if (coords.length >= count) return coords
        coords.push([q, r])
        q += dq
        r += dr
      }
    }
    ring += 1
  }
  return coords
}

export function layoutHexGrid(groups: readonly HiveGroup[], radius = 78): HiveGridResult {
  const slots: readonly (readonly [number, number])[] =
    groups.length === 0
      ? []
      : groups.length === 1
        ? [[0, -1]]
        : groups.length === 2
          ? [
              [1, -1],
              [-1, 0],
            ]
          : groups.length === 3
            ? [
                [0, -1],
                [1, 0],
                [-1, 1],
              ]
            : generateSpiralCoords(groups.length)

  const tiles: HexTile[] = []
  let minX = -radius * 1.4
  let maxX = radius * 1.4
  let minY = -radius * 1.4
  let maxY = radius * 1.4

  groups.forEach((group, idx) => {
    const axial = slots[idx] ?? [0, -1]
    const center = axialToPixel(axial[0], axial[1], radius)
    tiles.push({
      group,
      cx: center.x,
      cy: center.y,
      radius,
      points: hexPoints(center.x, center.y, radius),
    })
    minX = Math.min(minX, center.x - radius * 1.2)
    maxX = Math.max(maxX, center.x + radius * 1.2)
    minY = Math.min(minY, center.y - radius * 1.2)
    maxY = Math.max(maxY, center.y + radius * 1.2)
  })

  const pad = 24
  return {
    tiles,
    coordinatorPoint: { x: 0, y: 0 },
    viewBox: {
      x: minX - pad,
      y: minY - pad,
      width: maxX - minX + pad * 2,
      height: maxY - minY + pad * 2,
    },
  }
}
