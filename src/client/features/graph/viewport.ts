import type { Point2D, ViewBoxRect } from './layout.ts'

export const CANVAS_ZOOM_MIN = 0.5
export const CANVAS_ZOOM_MAX = 3
export const ZOOM_STEP_FACTOR = 1.25

export interface CanvasViewport {
  readonly zoom: number
  readonly panX: number
  readonly panY: number
}

export const IDENTITY_VIEWPORT: CanvasViewport = {
  zoom: 1,
  panX: 0,
  panY: 0,
}

export interface CanvasZoomControlsState {
  readonly zoom: number
  readonly isTransformed: boolean
  readonly zoomIn: () => void
  readonly zoomOut: () => void
  readonly reset: () => void
}

export function isViewportTransformed(viewport: CanvasViewport): boolean {
  return viewport.zoom !== 1 || viewport.panX !== 0 || viewport.panY !== 0
}

export function applyViewport(base: ViewBoxRect, viewport: CanvasViewport): ViewBoxRect {
  if (!isViewportTransformed(viewport)) {
    return base
  }
  const width = base.width / viewport.zoom
  const height = base.height / viewport.zoom
  const centerX = base.x + base.width / 2 + viewport.panX
  const centerY = base.y + base.height / 2 + viewport.panY
  return {
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  }
}

export function zoomViewportAtPoint(
  current: CanvasViewport,
  base: ViewBoxRect,
  anchor: Point2D,
  rawZoom: number,
): CanvasViewport {
  const clamped = Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, rawZoom))
  const nextZoom = Math.round(clamped * 10_000) / 10_000
  if (nextZoom === current.zoom) {
    return current
  }
  const baseCx = base.x + base.width / 2
  const baseCy = base.y + base.height / 2
  const ratio = current.zoom / nextZoom
  const nextPanX = anchor.x - baseCx - (anchor.x - baseCx - current.panX) * ratio
  const nextPanY = anchor.y - baseCy - (anchor.y - baseCy - current.panY) * ratio
  if (Math.abs(nextZoom - 1) < 0.001 && Math.abs(nextPanX) < 0.01 && Math.abs(nextPanY) < 0.01) {
    return IDENTITY_VIEWPORT
  }
  return {
    zoom: nextZoom,
    panX: nextPanX,
    panY: nextPanY,
  }
}
