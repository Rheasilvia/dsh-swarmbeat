import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Point2D, ViewBoxRect } from './layout.ts'

export function tryInvertScreenCtm(svg: SVGSVGElement): DOMMatrix | null {
  if (typeof svg.getScreenCTM !== 'function') return null
  const ctm = svg.getScreenCTM()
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
  svg: SVGSVGElement | null,
  clientDx: number,
  clientDy: number,
  viewBox: ViewBoxRect,
): Point2D {
  if (svg !== null) {
    const inv = tryInvertScreenCtm(svg)
    if (inv !== null) {
      return {
        x: inv.a * clientDx + inv.c * clientDy,
        y: inv.b * clientDx + inv.d * clientDy,
      }
    }
    const rect = svg.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const scale = Math.max(viewBox.width / rect.width, viewBox.height / rect.height)
      return { x: clientDx * scale, y: clientDy * scale }
    }
  }
  return { x: clientDx, y: clientDy }
}

export function clientPointToSvgPoint(
  svg: SVGSVGElement | null,
  clientX: number,
  clientY: number,
  viewBox: ViewBoxRect,
  allowScreenCtm = true,
): Point2D {
  if (svg !== null) {
    if (allowScreenCtm) {
      const inv = tryInvertScreenCtm(svg)
      if (inv !== null) {
        return {
          x: inv.a * clientX + inv.c * clientY + inv.e,
          y: inv.b * clientX + inv.d * clientY + inv.f,
        }
      }
    }
    const rect = svg.getBoundingClientRect()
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

export function chainPointerHandler<E extends ReactPointerEvent<SVGSVGElement>>(
  first: (event: E) => void,
  second: (event: E) => void,
): (event: E) => void {
  return (event: E) => {
    first(event)
    second(event)
  }
}
