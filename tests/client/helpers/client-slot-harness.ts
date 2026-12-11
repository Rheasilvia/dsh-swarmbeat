import type {
  ConversationNodeDefinition,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ComponentType } from 'react'
import * as clientPlugin from '@client'
import { createClientTranslator } from './translator.ts'

export interface RegisteredSlotDescriptor {
  readonly name: string
  readonly key?: string
  readonly id?: string
  readonly priority?: number
  readonly inject?: () => Record<string, unknown>
}

export interface RegisteredSlotEntry {
  readonly descriptor: RegisteredSlotDescriptor
  readonly component: ComponentType<Record<string, unknown>>
}

export interface RegisteredActivitySource {
  readonly id: string
  readonly observe: (sessionId: string) => {
    readonly getSnapshot: () => readonly unknown[]
  }
}

export interface SessionListSnapshot {
  readonly projectionsBySession: Record<string, { readonly values: Record<string, unknown> }>
}

export interface ApplyClientPluginOptions {
  readonly getSessionList?: () => SessionListSnapshot
}

export interface ClientSlotHarness {
  readonly registeredSlots: readonly RegisteredSlotEntry[]
  readonly registeredUserTextRules: readonly UserTextRule<never>[]
  readonly registeredEventDefinitions: readonly ConversationNodeDefinition<never>[]
  readonly openedResources: readonly string[]
  readonly getActivitySource: () => RegisteredActivitySource | undefined
  readonly disposeEffects: () => void
}

export function applyClientPlugin(options: ApplyClientPluginOptions = {}): ClientSlotHarness {
  const registeredSlots: RegisteredSlotEntry[] = []
  const registeredUserTextRules: Array<UserTextRule<never>> = []
  const registeredEventDefinitions: Array<ConversationNodeDefinition<never>> = []
  const openedResources: string[] = []
  const effectDisposers: Array<() => void> = []
  let registeredActivitySource: RegisteredActivitySource | undefined
  const getSessionList = options.getSessionList ?? (() => ({ projectionsBySession: {} }))

  const collectEffect = (fn: () => (() => void) | void) => {
    const result = fn()
    if (typeof result === 'function') effectDisposers.push(result)
    return result
  }

  const slotRegistry = {
    inject: (_name: string, fn: () => unknown) => {
      fn()
      return () => {}
    },
    register: (
      descriptor: RegisteredSlotDescriptor,
      component: ComponentType<Record<string, unknown>>,
    ) => {
      registeredSlots.push({ descriptor, component })
      return () => {}
    },
  }

  const mockCtx = {
    effect: collectEffect,
    locale: {
      register: () => () => {},
      bind: () => (key: string) => createClientTranslator('en')(key as never),
    },
    slots: slotRegistry,
    inject: (_deps: readonly string[], fn: (scope: Record<string, unknown>) => void) => {
      fn({
        sidebarRight: {
          openResource: (address: string) => {
            openedResources.push(address)
          },
        },
        sidebarRightTabs: { register: () => () => {} },
        slots: slotRegistry,
        effect: collectEffect,
        uiConversation: {
          events: {
            register: (definition: ConversationNodeDefinition<never>) => {
              registeredEventDefinitions.push(definition)
              return () => {}
            },
          },
          userText: {
            register: (rule: UserTextRule<never>) => {
              registeredUserTextRules.push(rule)
              return () => {}
            },
          },
        },
        sessions: {
          list: {
            getSnapshot: getSessionList,
            subscribe: () => () => {},
          },
        },
        sessionActivities: {
          registerSource: (source: RegisteredActivitySource) => {
            registeredActivitySource = source
            return () => {}
          },
        },
      })
      return () => {}
    },
  }

  clientPlugin.apply(mockCtx as never)

  return {
    registeredSlots,
    registeredUserTextRules,
    registeredEventDefinitions,
    openedResources,
    getActivitySource: () => registeredActivitySource,
    disposeEffects: () => {
      for (const dispose of effectDisposers.splice(0, effectDisposers.length)) {
        dispose()
      }
    },
  }
}
