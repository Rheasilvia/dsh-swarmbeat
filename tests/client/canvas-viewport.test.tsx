import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CANVAS_ZOOM_MAX,
  CANVAS_ZOOM_MIN,
  CanvasZoomControls,
  IDENTITY_VIEWPORT,
  formatViewBox,
  useCanvasLayoutState,
  useCanvasViewport,
  type CanvasViewport,
  type ViewBoxRect,
} from '@client/ui'
import { expectNoA11yViolations } from './helpers/a11y-helper.ts'
import { createClientTranslator } from './helpers/translator.ts'

function parseSvgViewBox(svg: Element): [number, number, number, number] {
  const parts = (svg.getAttribute('viewBox') ?? '').split(' ').map(Number)
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!]
}

function SvgViewportHarness({
  baseViewBox,
  resetKey = 's-1',
  disabled = false,
  onSymbolClick,
}: {
  readonly baseViewBox: ViewBoxRect
  readonly resetKey?: string | null
  readonly disabled?: boolean
  readonly onSymbolClick?: () => void
}) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [viewport, setViewport] = useState<CanvasViewport>(IDENTITY_VIEWPORT)
  const { viewBox, isPanning, zoomControls, svgHandlers } = useCanvasViewport({
    svgRef,
    baseViewBox,
    viewport,
    onViewportChange: setViewport,
    resetKey,
    disabled,
  })

  return (
    <div>
      <svg
        ref={svgRef}
        aria-label="Test canvas"
        data-testid="test-svg-canvas"
        viewBox={formatViewBox(viewBox)}
        data-panning={isPanning ? 'true' : undefined}
        {...svgHandlers}
      >
        <g
          role="graphics-symbol"
          tabIndex={0}
          aria-label="Test symbol"
          data-testid="test-symbol"
          onClick={onSymbolClick}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onSymbolClick?.()
            }
          }}
        >
          <rect x={0} y={0} width={20} height={20} />
        </g>
      </svg>
      <CanvasZoomControls controls={zoomControls} t={createClientTranslator('en')} />
    </div>
  )
}

function DivLayoutHarness({
  swarmId,
  mode,
  disabled = false,
}: {
  readonly swarmId: string | null
  readonly mode: string
  readonly disabled?: boolean
}) {
  const divRef = useRef<HTMLDivElement | null>(null)
  const { dragOffsets, viewport, canResetLayout, moveNode, setViewport, resetLayout } =
    useCanvasLayoutState(swarmId, mode)
  const { viewBox, isPanning, zoomControls, svgHandlers } = useCanvasViewport({
    svgRef: divRef,
    baseViewBox: { x: 0, y: 0, width: 200, height: 100 },
    viewport,
    onViewportChange: setViewport,
    resetKey: swarmId,
    disabled,
  })

  return (
    <div>
      <div
        ref={divRef}
        data-testid="test-div-canvas"
        data-viewbox={formatViewBox(viewBox)}
        data-panning={isPanning ? 'true' : undefined}
        data-can-reset={canResetLayout ? 'true' : 'false'}
        data-offsets={JSON.stringify(dragOffsets)}
        {...svgHandlers}
      />
      <button
        type="button"
        data-testid="move-node"
        onClick={() => moveNode('n1', { x: 12, y: -4 })}
      >
        Move
      </button>
      <button type="button" data-testid="reset-layout" onClick={resetLayout}>
        Reset
      </button>
      <CanvasZoomControls controls={zoomControls} t={createClientTranslator('en')} />
    </div>
  )
}

describe('shared CanvasZoomControls and canvas viewport primitives', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('renders accessible CanvasZoomControls with token classes, boundary disables, and callbacks', async () => {
    const user = userEvent.setup()
    const zoomIn = vi.fn()
    const zoomOut = vi.fn()
    const reset = vi.fn()

    const { container, rerender } = render(
      <CanvasZoomControls
        controls={{
          zoom: 1,
          isTransformed: false,
          zoomIn,
          zoomOut,
          reset,
        }}
        t={createClientTranslator('en')}
      />,
    )

    const group = screen.getByRole('group', { name: 'Canvas zoom controls' })
    expect(group).toBe(screen.getByTestId('swarm-graph-zoom-controls'))
    expect(group.className).toMatch(/swarmTokens/)
    expect(group.className).toMatch(/inlineRow/)

    const outBtn = screen.getByTestId('swarm-graph-zoom-out')
    const resetBtn = screen.getByTestId('swarm-graph-zoom-reset')
    const inBtn = screen.getByTestId('swarm-graph-zoom-in')

    expect(outBtn).toHaveAccessibleName('Zoom out')
    expect(outBtn).toBeEnabled()
    expect(resetBtn).toHaveTextContent('100%')
    expect(resetBtn).toHaveAccessibleName('Reset view (100%)')
    expect(resetBtn).toBeDisabled()
    expect(inBtn).toHaveAccessibleName('Zoom in')
    expect(inBtn).toBeEnabled()

    await user.click(inBtn)
    await user.click(outBtn)
    expect(zoomIn).toHaveBeenCalledTimes(1)
    expect(zoomOut).toHaveBeenCalledTimes(1)
    expect(reset).not.toHaveBeenCalled()

    await expectNoA11yViolations(container)

    rerender(
      <CanvasZoomControls
        controls={{
          zoom: CANVAS_ZOOM_MIN,
          isTransformed: true,
          zoomIn,
          zoomOut,
          reset,
        }}
        t={createClientTranslator('en')}
      />,
    )
    expect(outBtn).toBeDisabled()
    expect(resetBtn).toBeEnabled()
    expect(resetBtn).toHaveTextContent('50%')
    await user.click(resetBtn)
    expect(reset).toHaveBeenCalledTimes(1)

    rerender(
      <CanvasZoomControls
        controls={{
          zoom: CANVAS_ZOOM_MAX,
          isTransformed: true,
          zoomIn,
          zoomOut,
          reset,
        }}
        t={createClientTranslator('zh')}
      />,
    )
    expect(inBtn).toBeDisabled()
    expect(outBtn).toBeEnabled()
    expect(screen.getByRole('group', { name: '画布缩放控制' })).toBe(group)
    expect(inBtn).toHaveAccessibleName('放大')
    expect(outBtn).toHaveAccessibleName('缩小')
    expect(resetBtn).toHaveAccessibleName('重置视图 (300%)')
  })

  it('drives SVG pointer-centered wheel/pinch zoom, >4px drag pan with click suppression, and resets via useCanvasViewport', async () => {
    const user = userEvent.setup()
    const onSymbolClick = vi.fn()
    const baseViewBox: ViewBoxRect = { x: -100, y: -50, width: 400, height: 200 }

    render(<SvgViewportHarness baseViewBox={baseViewBox} onSymbolClick={onSymbolClick} />)

    const svg = screen.getByTestId('test-svg-canvas')
    const symbol = screen.getByTestId('test-symbol')
    expect(svg).toHaveAttribute('viewBox', '-100.0 -50.0 400.0 200.0')
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 200,
      width: 400,
      height: 200,
      toJSON: () => ({}),
    })

    const wheelIn = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -150,
      clientX: 300,
      clientY: 100,
    })
    fireEvent(svg, wheelIn)
    expect(wheelIn.defaultPrevented).toBe(true)

    const zoomedVb = parseSvgViewBox(svg)
    expect(zoomedVb[2]).toBeLessThan(400)
    const svgAnchorX = zoomedVb[0] + (300 / 400) * zoomedVb[2]
    const svgAnchorY = zoomedVb[1] + (100 / 200) * zoomedVb[3]
    expect(svgAnchorX).toBeCloseTo(200, 0)
    expect(svgAnchorY).toBeCloseTo(50, 0)

    const pinchZoom = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -50,
      ctrlKey: true,
      clientX: 300,
      clientY: 100,
    })
    fireEvent(svg, pinchZoom)
    expect(pinchZoom.defaultPrevented).toBe(true)
    expect(parseSvgViewBox(svg)[2]).toBeLessThan(zoomedVb[2])

    for (let i = 0; i < 20; i += 1) {
      fireEvent(
        svg,
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: -250,
          clientX: 200,
          clientY: 100,
        }),
      )
    }
    expect(parseSvgViewBox(svg)[2]).toBeCloseTo(400 / 3, 1)
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toHaveTextContent('300%')

    for (let i = 0; i < 40; i += 1) {
      fireEvent(
        svg,
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY: 250,
          clientX: 200,
          clientY: 100,
        }),
      )
    }
    expect(parseSvgViewBox(svg)[2]).toBeCloseTo(800, 1)
    expect(screen.getByTestId('swarm-graph-zoom-reset')).toHaveTextContent('50%')

    await user.click(screen.getByTestId('swarm-graph-zoom-reset'))
    expect(svg).toHaveAttribute('viewBox', '-100.0 -50.0 400.0 200.0')

    fireEvent.pointerDown(symbol, { button: 0, clientX: 50, clientY: 50, pointerId: 1 })
    fireEvent.pointerMove(symbol, { clientX: 53, clientY: 52, pointerId: 1 })
    expect(svg).not.toHaveAttribute('data-panning')
    fireEvent.pointerUp(symbol, { clientX: 53, clientY: 52, pointerId: 1 })
    fireEvent.click(symbol)
    expect(onSymbolClick).toHaveBeenCalledTimes(1)
    expect(svg).toHaveAttribute('viewBox', '-100.0 -50.0 400.0 200.0')

    fireEvent.pointerDown(symbol, { button: 0, clientX: 50, clientY: 50, pointerId: 2 })
    fireEvent.pointerMove(symbol, { clientX: 90, clientY: 70, pointerId: 2 })
    expect(svg).toHaveAttribute('data-panning', 'true')
    const pannedVb = parseSvgViewBox(svg)
    expect(pannedVb[0]).toBeCloseTo(-140, 1)
    expect(pannedVb[1]).toBeCloseTo(-70, 1)
    fireEvent.pointerUp(symbol, { clientX: 90, clientY: 70, pointerId: 2 })
    expect(svg).not.toHaveAttribute('data-panning')
    fireEvent.click(symbol)
    expect(onSymbolClick).toHaveBeenCalledTimes(1)

    fireEvent.dblClick(symbol)
    expect(parseSvgViewBox(svg)[0]).toBeCloseTo(-140, 1)

    fireEvent.dblClick(svg)
    expect(svg).toHaveAttribute('viewBox', '-100.0 -50.0 400.0 200.0')
  })

  it('supports generic HTML element bounding-rect zoom/pan, disabled/resetKey cancellation, and useCanvasLayoutState resets', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<DivLayoutHarness swarmId="s-1" mode="preview" />)

    const surface = screen.getByTestId('test-div-canvas')
    expect(surface).toHaveAttribute('data-viewbox', '0.0 0.0 200.0 100.0')
    expect(surface).toHaveAttribute('data-can-reset', 'false')

    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      toJSON: () => ({}),
    })

    fireEvent(
      surface,
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -120,
        clientX: 150,
        clientY: 50,
      }),
    )
    expect(surface.getAttribute('data-viewbox')).not.toBe('0.0 0.0 200.0 100.0')
    expect(surface).toHaveAttribute('data-can-reset', 'true')

    await user.click(screen.getByTestId('move-node'))
    expect(surface).toHaveAttribute('data-offsets', '{"n1":{"x":12,"y":-4}}')

    rerender(<DivLayoutHarness swarmId="s-1" mode="compare" />)
    expect(surface).toHaveAttribute('data-viewbox', '0.0 0.0 200.0 100.0')
    expect(surface).toHaveAttribute('data-offsets', '{"n1":{"x":12,"y":-4}}')
    expect(surface).toHaveAttribute('data-can-reset', 'true')

    fireEvent.pointerDown(surface, { button: 0, clientX: 20, clientY: 20, pointerId: 1 })
    fireEvent.pointerMove(surface, { clientX: 50, clientY: 40, pointerId: 1 })
    expect(surface).toHaveAttribute('data-panning', 'true')

    rerender(<DivLayoutHarness swarmId="s-2" mode="compare" />)
    expect(surface).not.toHaveAttribute('data-panning')
    expect(surface).toHaveAttribute('data-viewbox', '0.0 0.0 200.0 100.0')
    expect(surface).toHaveAttribute('data-offsets', '{}')
    expect(surface).toHaveAttribute('data-can-reset', 'false')

    rerender(<DivLayoutHarness swarmId="s-2" mode="compare" disabled />)
    const blockedWheel = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -120,
      clientX: 100,
      clientY: 50,
    })
    fireEvent(surface, blockedWheel)
    expect(blockedWheel.defaultPrevented).toBe(true)
    expect(surface).toHaveAttribute('data-viewbox', '0.0 0.0 200.0 100.0')

    fireEvent.pointerDown(surface, { button: 0, clientX: 10, clientY: 10, pointerId: 2 })
    fireEvent.pointerMove(surface, { clientX: 40, clientY: 40, pointerId: 2 })
    expect(surface).not.toHaveAttribute('data-panning')
    expect(surface).toHaveAttribute('data-viewbox', '0.0 0.0 200.0 100.0')
  })

  it('re-attaches wheel zoom listener when target canvas element unmounts and remounts', () => {
    function RemountableHarness({ hidden }: { readonly hidden: boolean }) {
      const ref = useRef<HTMLDivElement | null>(null)
      const [viewport, setViewport] = useState<CanvasViewport>(IDENTITY_VIEWPORT)
      const { zoomControls, svgHandlers, canvasRef } = useCanvasViewport<HTMLDivElement>({
        svgRef: ref,
        baseViewBox: { x: 0, y: 0, width: 200, height: 100 },
        viewport,
        onViewportChange: setViewport,
        resetKey: 'remount',
      })

      if (hidden) {
        return <div data-testid="placeholder-error" />
      }
      return (
        <div>
          <div
            ref={(node) => {
              ref.current = node
              canvasRef(node)
            }}
            data-testid="remount-canvas"
            {...svgHandlers}
          />
          <CanvasZoomControls controls={zoomControls} t={createClientTranslator('en')} />
        </div>
      )
    }

    const { rerender } = render(<RemountableHarness hidden />)
    expect(screen.getByTestId('placeholder-error')).toBeInTheDocument()

    rerender(<RemountableHarness hidden={false} />)
    const canvas = screen.getByTestId('remount-canvas')
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      toJSON: () => ({}),
    })

    const wheelIn = new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: -120,
      clientX: 100,
      clientY: 50,
    })
    fireEvent(canvas, wheelIn)
    expect(wheelIn.defaultPrevented).toBe(true)
    expect(screen.getByTestId('swarm-graph-zoom-reset')).not.toHaveTextContent('100%')
  })
})
