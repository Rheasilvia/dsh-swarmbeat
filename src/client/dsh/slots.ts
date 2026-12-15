import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, type ComponentType, type ReactNode } from 'react'
import type { SwarmMemberView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { SlotErrorBoundary } from '@client/components/SlotErrorBoundary'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'agy-swarm': SwarmLocaleKey
  }
  interface GlobalStandardProps {
    useSessions: <R>(selector: (state: SessionListState) => R) => R
  }
  interface SessionStandardProps {
    sessionId: string
  }
  interface SlotMap {
    'conversation.session.header.actions.subagent.footer': {
      kind: 'list'
      scope: 'session'
    }
    'tool.call.toolview': {
      kind: 'keyed'
      scope: 'session'
      owner: {
        readonly phase: 'preparing' | 'start' | 'result'
        readonly toolName: string
        readonly block: {
          readonly argsRaw?: string
          readonly call?: { readonly argsRaw?: string }
          readonly kind?: string
          readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
          readonly error?: { readonly name?: string; readonly code?: string }
          readonly isError?: boolean
        }
      }
    }
  }
}

export const SWARM_TAB_PROVIDER_ID = 'dsh-swarmbeat'
export const SWARM_RESOURCE_PREFIX = 'dsh-resource://agy-swarm/session/'

export interface OpenSwarmBoardHandler {
  openBoard: (sessionId: string) => void
}

export interface OpenSwarmSurfaceHandlers {
  openBoard: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

export function isSlotRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readOptionalLocaleString(props: unknown, key: SwarmLocaleKey): string | undefined {
  if (!isSlotRecord(props)) return undefined
  const tCandidate = props['t']
  if (typeof tCandidate !== 'function') return undefined
  try {
    const label = (tCandidate as Translate<SwarmLocaleKey>)(key)
    return typeof label === 'string' && label.length > 0 ? label : undefined
  } catch {
    return undefined
  }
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
