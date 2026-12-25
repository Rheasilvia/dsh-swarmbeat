import { Component, type ReactNode } from 'react'
import { cx } from './class-names.ts'
import tokensCss from './tokens.module.css'
import primitives from './primitives.module.css'
import css from './SlotErrorBoundary.module.css'

export interface SlotErrorBoundaryProps {
  readonly fallback?: ReactNode | ((error: Error, reset: () => void) => ReactNode)
  readonly fallbackText?: string
  readonly retryLabel?: string
  readonly resetKeys?: readonly unknown[]
  readonly onReset?: () => void
  readonly onError?: (error: Error) => void
  readonly children?: ReactNode
}

interface SlotErrorBoundaryState {
  readonly error: Error | null
  readonly prevResetKeys: readonly unknown[] | undefined
}

function areResetKeysEqual(
  left: readonly unknown[] | undefined,
  right: readonly unknown[] | undefined,
): boolean {
  if (left === right) return true
  if (left === undefined || right === undefined) return false
  if (left.length !== right.length) return false
  for (let idx = 0; idx < left.length; idx += 1) {
    if (!Object.is(left[idx], right[idx])) return false
  }
  return true
}

export class SlotErrorBoundary extends Component<SlotErrorBoundaryProps, SlotErrorBoundaryState> {
  override state: SlotErrorBoundaryState = {
    error: null,
    prevResetKeys: this.props.resetKeys,
  }

  static getDerivedStateFromError(error: unknown): Pick<SlotErrorBoundaryState, 'error'> {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }

  static getDerivedStateFromProps(
    props: SlotErrorBoundaryProps,
    state: SlotErrorBoundaryState,
  ): SlotErrorBoundaryState | null {
    if (areResetKeysEqual(props.resetKeys, state.prevResetKeys)) {
      return null
    }
    return {
      error: null,
      prevResetKeys: props.resetKeys,
    }
  }

  override componentDidCatch(error: Error): void {
    this.props.onError?.(error)
  }

  private readonly handleReset = (): void => {
    this.props.onReset?.()
    this.setState({
      error: null,
      prevResetKeys: this.props.resetKeys,
    })
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      if (this.props.fallback !== undefined) {
        return typeof this.props.fallback === 'function'
          ? this.props.fallback(this.state.error, this.handleReset)
          : this.props.fallback
      }
      return (
        <div
          role="alert"
          data-testid="swarm-slot-error-fallback"
          className={cx(tokensCss['swarmTokens'], primitives['inlineRow'], css['fallback'])}
        >
          <span>{this.props.fallbackText ?? 'Swarm view failed to render'}</span>
          <button
            type="button"
            className={cx(primitives['pill'], primitives['focusRing'], css['retryButton'])}
            data-testid="swarm-slot-error-retry"
            onClick={this.handleReset}
          >
            {this.props.retryLabel ?? 'Retry'}
          </button>
        </div>
      )
    }
    return this.props.children ?? null
  }
}
