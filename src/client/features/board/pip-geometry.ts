import {
  clampStagePipGeometry,
  DEFAULT_PIP_GEOMETRY,
  MAX_PIP_HEIGHT,
  MAX_PIP_WIDTH,
  MIN_PIP_HEIGHT,
  MIN_PIP_WIDTH,
  type StagePipGeometry,
} from '@client/state/preferences'

export const NARROW_PANE_BREAKPOINT = 640
export const EXPANDED_PIP_SIZE = Object.freeze({ width: 580, height: 430 })
export const PIP_ZOOM_STEP_SCALE = 0.16
export const PIP_EDGE_INSET_PX = 24

export interface PipContainerBounds {
  readonly width: number
  readonly height: number
}

export interface PipResizeStart {
  readonly dir: 'bl' | 'br'
  readonly startWidth: number
  readonly startHeight: number
  readonly startOffsetX: number
  readonly startOffsetY: number
}

export interface PipDragStart {
  readonly width: number
  readonly height: number
  readonly originX: number
  readonly originY: number
}

function clampAxis(value: number, min: number, max: number): number {
  const clamped = Math.min(max, Math.max(min, value))
  return clamped === 0 ? 0 : clamped
}

function clampAxisOffset(
  offset: number,
  containerSize: number | undefined,
  pipSize: number,
  negative: boolean,
): number {
  if (containerSize === undefined || !Number.isFinite(containerSize) || containerSize <= 0) {
    return offset
  }
  const effective = Math.min(pipSize, Math.max(0, containerSize - PIP_EDGE_INSET_PX))
  const limit = Math.max(0, Math.round(containerSize - effective - PIP_EDGE_INSET_PX))
  return negative ? clampAxis(offset, -limit, 0) : clampAxis(offset, 0, limit)
}

export function clampPipGeometry(
  geometry: Partial<StagePipGeometry>,
  containerBounds?: PipContainerBounds,
): StagePipGeometry {
  const base = clampStagePipGeometry(geometry)
  return {
    width: base.width,
    height: base.height,
    offsetX: clampAxisOffset(base.offsetX, containerBounds?.width, base.width, true),
    offsetY: clampAxisOffset(base.offsetY, containerBounds?.height, base.height, false),
  }
}

export function toPipCssVars(
  geometry: StagePipGeometry,
): Readonly<Record<'--pip-x' | '--pip-y' | '--pip-w' | '--pip-h', string>> {
  return {
    '--pip-x': `${String(geometry.offsetX)}px`,
    '--pip-y': `${String(geometry.offsetY)}px`,
    '--pip-w': `${String(geometry.width)}px`,
    '--pip-h': `${String(geometry.height)}px`,
  }
}

export function applyPipCssVars(element: HTMLElement, geometry: StagePipGeometry): void {
  for (const [name, value] of Object.entries(toPipCssVars(geometry))) {
    element.style.setProperty(name, value)
  }
}

export function stepPipZoom(
  geometry: StagePipGeometry,
  deltaScale: number,
  containerBounds?: PipContainerBounds,
): StagePipGeometry {
  return clampPipGeometry(
    {
      ...geometry,
      width: geometry.width + DEFAULT_PIP_GEOMETRY.width * deltaScale,
      height: geometry.height + DEFAULT_PIP_GEOMETRY.height * deltaScale,
    },
    containerBounds,
  )
}

export function computePipDragGeometry(
  start: PipDragStart,
  dx: number,
  dy: number,
  containerBounds?: PipContainerBounds,
): StagePipGeometry {
  return clampPipGeometry(
    {
      width: start.width,
      height: start.height,
      offsetX: start.originX + dx,
      offsetY: start.originY + dy,
    },
    containerBounds,
  )
}

export function computePipResizeGeometry(
  start: PipResizeStart,
  dx: number,
  dy: number,
  containerBounds?: PipContainerBounds,
): StagePipGeometry {
  const rawWidth = start.dir === 'bl' ? start.startWidth - dx : Math.round(start.startWidth + dx)
  const width = clampAxis(rawWidth, MIN_PIP_WIDTH, MAX_PIP_WIDTH)
  const height = clampAxis(
    start.dir === 'bl' ? start.startHeight + dy : Math.round(start.startHeight + dy),
    MIN_PIP_HEIGHT,
    MAX_PIP_HEIGHT,
  )
  return clampPipGeometry(
    {
      width,
      height,
      offsetX:
        start.dir === 'bl' ? start.startOffsetX : start.startOffsetX + (width - start.startWidth),
      offsetY: start.startOffsetY,
    },
    containerBounds,
  )
}

export function formatPipZoomPercent(width: number): number {
  return Math.round((width / DEFAULT_PIP_GEOMETRY.width) * 100)
}
