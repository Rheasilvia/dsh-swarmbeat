import type { PointerEvent as ReactPointerEvent } from 'react'

export {
  capturePointer,
  clientDeltaToSvgDelta,
  clientPointToSvgPoint,
  formatViewBox,
  tryInvertScreenCtm,
} from '@client/domain/canvas-viewport'

export function chainPointerHandler<E extends ReactPointerEvent<SVGSVGElement>>(
  first: (event: E) => void,
  second: (event: E) => void,
): (event: E) => void {
  return (event: E) => {
    first(event)
    second(event)
  }
}
