import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, type ComponentType, type ReactNode } from 'react'
import type { SwarmProjectionSnapshot } from '#protocol'
import type { SwarmLocaleKey } from '#client/domain/locales'
import { readSwarmProjection } from '#client/domain/projection-reader'
import { SlotErrorBoundary } from '#client/primitives/SlotErrorBoundary'

export function useSessionSwarmProjection(
  useSessions: <R>(selector: (state: SessionListState) => R) => R,
  sessionId: string,
): SwarmProjectionSnapshot | null {
  return useSessions((state) => readSwarmProjection(state.projectionsBySession, sessionId))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalLocaleString(props: unknown, key: SwarmLocaleKey): string | undefined {
  if (!isRecord(props)) return undefined
  const tCandidate = props['t']
  if (typeof tCandidate !== 'function') return undefined
  try {
    const label = (tCandidate as Translate<SwarmLocaleKey>)(key)
    return typeof label === 'string' && label.length > 0 ? label : undefined
  } catch {
    return undefined
  }
}

export function renderTurnTriggerPlainFallback(props: unknown): ReactNode {
  const fallbackTitle =
    readOptionalLocaleString(props, 'slot.errorFallback') ?? 'Swarm view failed to render'
  let plainText = ''
  try {
    if (isRecord(props)) {
      const node = props['node']
      const data = isRecord(node) ? node['data'] : undefined
      const content = isRecord(data) ? data['content'] : undefined
      if (Array.isArray(content)) {
        const parts: string[] = []
        for (const item of content) {
          if (isRecord(item) && item['type'] === 'text' && typeof item['text'] === 'string') {
            parts.push(item['text'])
          }
        }
        plainText = parts.join('\n')
      }
    }
  } catch {
    plainText = ''
  }

  return createElement(
    'section',
    { 'data-testid': 'swarm-turn-trigger-fallback' },
    createElement('div', null, fallbackTitle),
    plainText.length > 0 ? createElement('pre', null, plainText) : null,
  )
}

export interface SlotErrorBoundaryWrapperOptions<P> {
  readonly fallback?: (props: P, error: Error, reset: () => void) => ReactNode
  readonly getResetKeys?: (props: P) => readonly unknown[]
}

export function withSlotErrorBoundary<P extends object>(
  Component: ComponentType<P>,
  options?: SlotErrorBoundaryWrapperOptions<P>,
): (props: P) => ReactNode {
  return function SwarmGuardedSlot(props: P): ReactNode {
    const fallbackText = readOptionalLocaleString(props, 'slot.errorFallback')
    const retryLabel = readOptionalLocaleString(props, 'slot.retry')
    const resetKeys = options?.getResetKeys?.(props)
    const fallbackFn = options?.fallback
    return createElement(
      SlotErrorBoundary,
      {
        ...(fallbackText !== undefined ? { fallbackText } : {}),
        ...(retryLabel !== undefined ? { retryLabel } : {}),
        ...(resetKeys !== undefined ? { resetKeys } : {}),
        ...(fallbackFn !== undefined
          ? { fallback: (error: Error, reset: () => void) => fallbackFn(props, error, reset) }
          : {}),
      },
      createElement(Component, props),
    )
  }
}
