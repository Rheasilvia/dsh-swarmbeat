export const CANVAS_ZOOM_MIN = 0.5
export const CANVAS_ZOOM_MAX = 3
export const ZOOM_STEP_FACTOR = 1.25

export interface Point2D {
  readonly x: number
  readonly y: number
}

export interface ViewBoxRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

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

interface ScreenCtmElement {
  getScreenCTM(): DOMMatrix | null
}

function hasScreenCtm(element: Element): element is Element & ScreenCtmElement {
  return 'getScreenCTM' in element && typeof element.getScreenCTM === 'function'
}

export function tryInvertScreenCtm(element: Element): DOMMatrix | null {
  if (!hasScreenCtm(element)) return null
  const ctm = element.getScreenCTM()
  if (ctm === null) return null
  try {
    const inv = ctm.inverse()
    if (
      Number.isFinite(inv.a) &&
      Number.isFinite(inv.b) &&
      Number.isFinite(inv.c) &&
      Number.isFinite(inv.d) &&
      Number.isFinite(inv.e) &&
      Number.isFinite(inv.f)
    ) {
      return inv
    }
    return null
  } catch {
    return null
  }
}

export function clientDeltaToSvgDelta(
  element: Element | null,
  clientDx: number,
  clientDy: number,
  viewBox: ViewBoxRect,
): Point2D {
  if (element !== null) {
    const inv = tryInvertScreenCtm(element)
    if (inv !== null) {
      return {
        x: inv.a * clientDx + inv.c * clientDy,
        y: inv.b * clientDx + inv.d * clientDy,
      }
    }
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const scale = Math.max(viewBox.width / rect.width, viewBox.height / rect.height)
      return { x: clientDx * scale, y: clientDy * scale }
    }
  }
  return { x: clientDx, y: clientDy }
}

export function clientPointToSvgPoint(
  element: Element | null,
  clientX: number,
  clientY: number,
  viewBox: ViewBoxRect,
  allowScreenCtm = true,
): Point2D {
  if (element !== null) {
    if (allowScreenCtm) {
      const inv = tryInvertScreenCtm(element)
      if (inv !== null) {
        return {
          x: inv.a * clientX + inv.c * clientY + inv.e,
          y: inv.b * clientX + inv.d * clientY + inv.f,
        }
      }
    }
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0 && viewBox.width > 0 && viewBox.height > 0) {
      const scale = Math.min(rect.width / viewBox.width, rect.height / viewBox.height)
      const offsetX = (rect.width - viewBox.width * scale) / 2
      const offsetY = (rect.height - viewBox.height * scale) / 2
      return {
        x: viewBox.x + (clientX - rect.left - offsetX) / scale,
        y: viewBox.y + (clientY - rect.top - offsetY) / scale,
      }
    }
  }
  return {
    x: viewBox.x + viewBox.width / 2,
    y: viewBox.y + viewBox.height / 2,
  }
}

export function capturePointer(target: Element, pointerId: number): void {
  if (typeof target.setPointerCapture !== 'function') return
  try {
    target.setPointerCapture(pointerId)
  } catch {
    return
  }
}

export function formatViewBox(viewBox: ViewBoxRect): string {
  return `${viewBox.x.toFixed(1)} ${viewBox.y.toFixed(1)} ${viewBox.width.toFixed(1)} ${viewBox.height.toFixed(1)}`
}
