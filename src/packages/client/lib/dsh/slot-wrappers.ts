import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, type ComponentType, type ReactNode } from 'react'
import type { SwarmProjectionSnapshot } from '../../../protocol/index.ts'
import type { SwarmLocaleKey } from '../domain/locales.ts'
import { readSwarmProjection } from '../domain/projection-reader.ts'
import { SlotErrorBoundary } from '../primitives/SlotErrorBoundary.tsx'

export function useSessionSwarmProjection(
  useSessions: <R>(selector: (state: SessionListState) => R) => R,
  sessionId: string,
): SwarmProjectionSnapshot | null {
  return useSessions((state) => readSwarmProjection(state.projectionsBySession, sessionId))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readOptionalLocaleFallback(props: unknown): string | undefined {
  if (!isRecord(props)) return undefined
  const tCandidate = props['t']
  if (typeof tCandidate !== 'function') return undefined
  try {
    const label = (tCandidate as Translate<SwarmLocaleKey>)('slot.errorFallback')
    return typeof label === 'string' && label.length > 0 ? label : undefined
  } catch {
    return undefined
  }
}

export function renderTurnTriggerPlainFallback(props: unknown): ReactNode {
  const fallbackTitle = readOptionalLocaleFallback(props) ?? 'Swarm view failed to render'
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

export function withSlotErrorBoundary<P extends object>(
  Component: ComponentType<P>,
  customFallback?: (props: P, error: Error) => ReactNode,
): (props: P) => ReactNode {
  return function SwarmGuardedSlot(props: P): ReactNode {
    const fallbackText = readOptionalLocaleFallback(props)
    return createElement(
      SlotErrorBoundary,
      {
        ...(fallbackText !== undefined ? { fallbackText } : {}),
        ...(customFallback !== undefined
          ? { fallback: (error: Error) => customFallback(props, error) }
          : {}),
      },
      createElement(Component, props),
    )
  }
}
