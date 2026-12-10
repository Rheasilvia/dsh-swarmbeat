import { Component, type ReactNode } from 'react'
import css from './SlotErrorBoundary.module.css'

export interface SlotErrorBoundaryProps {
  readonly fallback?: ReactNode | ((error: Error) => ReactNode)
  readonly fallbackText?: string
  readonly onError?: (error: Error) => void
  readonly children?: ReactNode
}

interface SlotErrorBoundaryState {
  readonly error: Error | null
}

export class SlotErrorBoundary extends Component<SlotErrorBoundaryProps, SlotErrorBoundaryState> {
  override state: SlotErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): SlotErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }

  override componentDidCatch(error: Error): void {
    this.props.onError?.(error)
  }

  override render(): ReactNode {
    if (this.state.error !== null) {
      if (this.props.fallback !== undefined) {
        return typeof this.props.fallback === 'function'
          ? this.props.fallback(this.state.error)
          : this.props.fallback
      }
      return (
        <div role="alert" data-testid="swarm-slot-error-fallback" className={css['fallback']}>
          {this.props.fallbackText ?? 'Swarm view failed to render'}
        </div>
      )
    }
    return this.props.children ?? null
  }
}
