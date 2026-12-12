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
  readonly order?: number
  readonly select?: (owner: never) => unknown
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
  readonly notifySessionList: () => void
  readonly disposeEffects: () => void
}

export function applyClientPlugin(options: ApplyClientPluginOptions = {}): ClientSlotHarness {
  const registeredSlots: RegisteredSlotEntry[] = []
  const registeredUserTextRules: Array<UserTextRule<never>> = []
  const registeredEventDefinitions: Array<ConversationNodeDefinition<never>> = []
  const openedResources: string[] = []
  const effectDisposers: Array<() => void> = []
  const sessionListeners = new Set<() => void>()
  let registeredActivitySource: RegisteredActivitySource | undefined
  const getSessionList = options.getSessionList ?? (() => ({ projectionsBySession: {} }))

  const collectEffect = (fn: () => (() => void) | void) => {
    const result = fn()
    if (typeof result === 'function') effectDisposers.push(result)
    return result
  }

  const slotRegistry = {
    inject: (_name: string, fn: () => unknown) => {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    register: (
      descriptor: RegisteredSlotDescriptor,
      component: ComponentType<Record<string, unknown>>,
    ) => {
      const entry: RegisteredSlotEntry = { descriptor, component }
      registeredSlots.push(entry)
      return () => {
        const index = registeredSlots.indexOf(entry)
        if (index !== -1) {
          registeredSlots.splice(index, 1)
        }
      }
    },
  }

  const mockCtx = {
    effect: collectEffect,
    locale: {
      register: () => () => {},
      bind: () => (key: string) => createClientTranslator('en')(key as never),
    },
    slots: slotRegistry,
    inject: (deps: readonly string[], fn: (scope: Record<string, unknown>) => void) => {
      if (deps.includes('sessionPanelActivities')) return () => {}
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
        get: (name: string) =>
          name !== 'sessions'
            ? undefined
            : {
                list: {
                  getSnapshot: getSessionList,
                  subscribe: (listener: () => void) => {
                    sessionListeners.add(listener)
                    return () => {
                      sessionListeners.delete(listener)
                    }
                  },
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
    notifySessionList: () => {
      for (const listener of [...sessionListeners]) {
        listener()
      }
    },
    disposeEffects: () => {
      for (const dispose of effectDisposers.splice(0, effectDisposers.length)) {
        dispose()
      }
    },
  }
}
