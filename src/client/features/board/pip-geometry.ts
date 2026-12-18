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
export const PIP_ZOOM_STEP_SCALE = 0.16
export const PIP_EDGE_INSET_PX = 24
export const PIP_EDGE_GAP_PX = 12
export const PIP_CHIP_ESTIMATED_HEIGHT_PX = 40
const COMPACT_PIP_MAX_HEIGHT_PX = 320

export interface PipContainerBounds {
  readonly width: number
  readonly height: number
}

export interface PipAnchorInset {
  readonly top: number
  readonly right: number
}

export interface PipObstacleBox {
  readonly bottom: number
  readonly rightSpan: number
}

export interface PipHostLayout {
  readonly bounds: PipContainerBounds
  readonly dockedPanel: PipObstacleBox | null
  readonly overlayPanelOpen: boolean
  readonly composerHeight: number
}

export const DEFAULT_PIP_ANCHOR: PipAnchorInset = Object.freeze({
  top: PIP_EDGE_GAP_PX,
  right: PIP_EDGE_GAP_PX,
})

const DOCKED_PANEL_SELECTOR =
  '[data-session-panel="docked"]:not([data-session-panel-motion="exit"])'
const OVERLAY_PANEL_SELECTOR =
  '[data-session-panel="overlay"]:not([data-session-panel-motion="exit"])'
const LAYOUT_OBSERVER_SELECTOR = '[data-session-panel], [data-composer-seat]'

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

function maxAxisForBounds(max: number, min: number, containerSize: number | undefined): number {
  if (containerSize === undefined || !Number.isFinite(containerSize) || containerSize <= 0) {
    return max
  }
  return Math.min(max, Math.max(min, Math.round(containerSize - PIP_EDGE_INSET_PX)))
}

function clampOffsetAxis(
  offset: number,
  containerSize: number | undefined,
  pipSize: number,
  edgeInset: number,
  negativeRange: boolean,
): number {
  if (containerSize === undefined || !Number.isFinite(containerSize) || containerSize <= 0) {
    return offset
  }
  const effective = Math.min(pipSize, Math.max(0, containerSize - PIP_EDGE_INSET_PX))
  const farLimit = Math.max(0, Math.round(containerSize - effective - edgeInset - PIP_EDGE_GAP_PX))
  const nearLimit = Math.max(0, Math.round(edgeInset - PIP_EDGE_GAP_PX))
  return negativeRange
    ? clampAxis(offset, -farLimit, nearLimit)
    : clampAxis(offset, -nearLimit, farLimit)
}

export function computePipAnchorInset(
  layout: PipHostLayout | undefined,
  pipSize: { readonly width: number; readonly height: number },
): PipAnchorInset {
  if (layout === undefined || layout.dockedPanel === null) {
    return DEFAULT_PIP_ANCHOR
  }
  const belowTop = Math.max(
    PIP_EDGE_GAP_PX,
    Math.round(layout.dockedPanel.bottom) + PIP_EDGE_GAP_PX,
  )
  const safeFloor = Math.max(
    0,
    layout.bounds.height - Math.max(0, layout.composerHeight) - PIP_EDGE_GAP_PX,
  )
  if (belowTop + pipSize.height <= safeFloor) {
    return { top: belowTop, right: PIP_EDGE_GAP_PX }
  }
  const leftOfPanelRight = Math.max(
    PIP_EDGE_GAP_PX,
    Math.round(layout.dockedPanel.rightSpan) + PIP_EDGE_GAP_PX,
  )
  if (leftOfPanelRight + pipSize.width + PIP_EDGE_GAP_PX <= layout.bounds.width) {
    return { top: PIP_EDGE_GAP_PX, right: leftOfPanelRight }
  }
  if (belowTop + pipSize.height + PIP_EDGE_GAP_PX <= layout.bounds.height) {
    return { top: belowTop, right: PIP_EDGE_GAP_PX }
  }
  return DEFAULT_PIP_ANCHOR
}

export function measurePipHostLayout(
  node: HTMLElement | null,
  containerWidth?: number,
): PipHostLayout | undefined {
  const parent = node?.parentElement
  const parentRect = parent?.getBoundingClientRect()
  const width = Math.round(
    containerWidth ??
      (parentRect && parentRect.width > 0 ? parentRect.width : (parent?.clientWidth ?? 0)),
  )
  const height = Math.round(
    parentRect && parentRect.height > 0 ? parentRect.height : (parent?.clientHeight ?? 0),
  )
  if (width <= 0 && height <= 0) return undefined
  const dockedEl = parent?.querySelector<HTMLElement>(DOCKED_PANEL_SELECTOR) ?? null
  let dockedPanel: PipObstacleBox | null = null
  if (dockedEl !== null && parentRect !== undefined) {
    const panelRect = dockedEl.getBoundingClientRect()
    if (panelRect.width > 0 && panelRect.height > 0) {
      dockedPanel = {
        bottom: Math.max(0, Math.round(panelRect.bottom - parentRect.top)),
        rightSpan: Math.max(0, Math.round(parentRect.right - panelRect.left)),
      }
    }
  }
  const overlayPanelOpen = parent?.querySelector(OVERLAY_PANEL_SELECTOR) !== null
  const composerEl = parent?.querySelector<HTMLElement>('[data-composer-seat]') ?? null
  const composerHeight =
    composerEl !== null ? Math.max(0, Math.round(composerEl.getBoundingClientRect().height)) : 0
  return {
    bounds: { width, height },
    dockedPanel,
    overlayPanelOpen,
    composerHeight,
  }
}

export function arePipHostLayoutsEqual(
  a: PipHostLayout | undefined,
  b: PipHostLayout | undefined,
): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  if (
    a.bounds.width !== b.bounds.width ||
    a.bounds.height !== b.bounds.height ||
    a.overlayPanelOpen !== b.overlayPanelOpen ||
    a.composerHeight !== b.composerHeight
  ) {
    return false
  }
  if (a.dockedPanel === b.dockedPanel) return true
  if (a.dockedPanel === null || b.dockedPanel === null) return false
  return (
    a.dockedPanel.bottom === b.dockedPanel.bottom &&
    a.dockedPanel.rightSpan === b.dockedPanel.rightSpan
  )
}

function nodeMatchesLayoutObstacle(node: Node): boolean {
  if (!(node instanceof Element)) return false
  return (
    node.matches(LAYOUT_OBSERVER_SELECTOR) || node.querySelector(LAYOUT_OBSERVER_SELECTOR) !== null
  )
}

export function observePipHostLayout(parent: HTMLElement, onLayoutChange: () => void): () => void {
  const observedExtras = new Set<Element>()
  const resizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          syncObservedExtras()
          onLayoutChange()
        })
      : null

  function syncObservedExtras(): void {
    if (resizeObserver === null) return
    const nextExtras = new Set<Element>()
    for (const el of parent.querySelectorAll(`${DOCKED_PANEL_SELECTOR}, [data-composer-seat]`)) {
      nextExtras.add(el)
      if (!observedExtras.has(el)) {
        resizeObserver.observe(el)
        observedExtras.add(el)
      }
    }
    for (const prev of observedExtras) {
      if (!nextExtras.has(prev)) {
        resizeObserver.unobserve(prev)
        observedExtras.delete(prev)
      }
    }
  }

  resizeObserver?.observe(parent)
  syncObservedExtras()

  const mutationObserver =
    typeof MutationObserver === 'function'
      ? new MutationObserver((records) => {
          const relevant = records.some((record) => {
            if (record.type === 'attributes') return true
            for (const extra of observedExtras) {
              if (!extra.isConnected) return true
            }
            for (const added of record.addedNodes) {
              if (nodeMatchesLayoutObstacle(added)) return true
            }
            for (const removed of record.removedNodes) {
              if (nodeMatchesLayoutObstacle(removed)) return true
            }
            return false
          })
          if (!relevant) return
          syncObservedExtras()
          onLayoutChange()
        })
      : null
  mutationObserver?.observe(parent, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-session-panel', 'data-session-panel-motion'],
  })

  return () => {
    mutationObserver?.disconnect()
    resizeObserver?.disconnect()
    observedExtras.clear()
  }
}

export function clampPipGeometry(
  geometry: Partial<StagePipGeometry>,
  containerBounds?: PipContainerBounds,
  anchor: PipAnchorInset = DEFAULT_PIP_ANCHOR,
): StagePipGeometry {
  const base = clampStagePipGeometry(geometry)
  const width = clampAxis(
    base.width,
    MIN_PIP_WIDTH,
    maxAxisForBounds(MAX_PIP_WIDTH, MIN_PIP_WIDTH, containerBounds?.width),
  )
  const height = clampAxis(
    base.height,
    MIN_PIP_HEIGHT,
    maxAxisForBounds(MAX_PIP_HEIGHT, MIN_PIP_HEIGHT, containerBounds?.height),
  )
  const renderedHeight =
    containerBounds !== undefined &&
    containerBounds.width > 0 &&
    containerBounds.width < NARROW_PANE_BREAKPOINT
      ? Math.min(height, COMPACT_PIP_MAX_HEIGHT_PX)
      : height
  return {
    width,
    height,
    offsetX: clampOffsetAxis(base.offsetX, containerBounds?.width, width, anchor.right, true),
    offsetY: clampOffsetAxis(
      base.offsetY,
      containerBounds?.height,
      renderedHeight,
      anchor.top,
      false,
    ),
  }
}

export function toPipAnchorVars(
  anchor: PipAnchorInset,
): Readonly<Record<'--pip-top' | '--pip-right', string>> {
  return {
    '--pip-top': `${String(anchor.top)}px`,
    '--pip-right': `${String(anchor.right)}px`,
  }
}

export function toPipCssVars(
  geometry: StagePipGeometry,
  anchor: PipAnchorInset = DEFAULT_PIP_ANCHOR,
): Readonly<
  Record<'--pip-x' | '--pip-y' | '--pip-w' | '--pip-h' | '--pip-top' | '--pip-right', string>
> {
  return {
    '--pip-x': `${String(geometry.offsetX)}px`,
    '--pip-y': `${String(geometry.offsetY)}px`,
    '--pip-w': `${String(geometry.width)}px`,
    '--pip-h': `${String(geometry.height)}px`,
    ...toPipAnchorVars(anchor),
  }
}

export function applyPipCssVars(
  element: HTMLElement,
  geometry: StagePipGeometry,
  anchor: PipAnchorInset = DEFAULT_PIP_ANCHOR,
): void {
  for (const [name, value] of Object.entries(toPipCssVars(geometry, anchor))) {
    element.style.setProperty(name, value)
  }
}

export function stepPipZoom(
  geometry: StagePipGeometry,
  deltaScale: number,
  containerBounds?: PipContainerBounds,
  anchor: PipAnchorInset = DEFAULT_PIP_ANCHOR,
): StagePipGeometry {
  return clampPipGeometry(
    {
      ...geometry,
      width: geometry.width + DEFAULT_PIP_GEOMETRY.width * deltaScale,
      height: geometry.height + DEFAULT_PIP_GEOMETRY.height * deltaScale,
    },
    containerBounds,
    anchor,
  )
}

export function computePipDragGeometry(
  start: PipDragStart,
  dx: number,
  dy: number,
  containerBounds?: PipContainerBounds,
  anchor: PipAnchorInset = DEFAULT_PIP_ANCHOR,
): StagePipGeometry {
  return clampPipGeometry(
    {
      width: start.width,
      height: start.height,
      offsetX: start.originX + dx,
      offsetY: start.originY + dy,
    },
    containerBounds,
    anchor,
  )
}

export function computePipResizeGeometry(
  start: PipResizeStart,
  dx: number,
  dy: number,
  containerBounds?: PipContainerBounds,
  anchor: PipAnchorInset = DEFAULT_PIP_ANCHOR,
): StagePipGeometry {
  const maxWidth = maxAxisForBounds(MAX_PIP_WIDTH, MIN_PIP_WIDTH, containerBounds?.width)
  const maxHeight = maxAxisForBounds(MAX_PIP_HEIGHT, MIN_PIP_HEIGHT, containerBounds?.height)
  const rawWidth = start.dir === 'bl' ? start.startWidth - dx : Math.round(start.startWidth + dx)
  const width = clampAxis(rawWidth, MIN_PIP_WIDTH, maxWidth)
  const height = clampAxis(
    start.dir === 'bl' ? start.startHeight + dy : Math.round(start.startHeight + dy),
    MIN_PIP_HEIGHT,
    maxHeight,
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
    anchor,
  )
}

export function formatPipZoomPercent(width: number): number {
  return Math.round((width / DEFAULT_PIP_GEOMETRY.width) * 100)
}
