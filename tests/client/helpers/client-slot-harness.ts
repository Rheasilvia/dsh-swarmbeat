import type {
  ConversationNodeDefinition,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { createElement, useSyncExternalStore, type ComponentType, type ReactNode } from 'react'
import * as clientPlugin from '@client'
import { createClientTranslator, type ClientTestLocale } from './translator.ts'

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
  readonly title: () => string
  readonly order?: number
  readonly uncounted?: boolean
  readonly observe: (sessionId: string) => {
    readonly getSnapshot: () => readonly unknown[]
    readonly subscribe?: (listener: () => void) => () => void
  }
}

export interface SessionProjectionEntrySnapshot {
  readonly values: Record<string, unknown>
  readonly state?: 'idle' | 'loading' | 'ready' | 'migration-required' | 'error'
}

export interface SessionSummaryEntrySnapshot {
  readonly formatStatus?: 'current' | 'migration-required'
  readonly projectionValues?: Record<string, unknown>
}

export interface SessionListSnapshot {
  readonly projectionsBySession: Record<string, SessionProjectionEntrySnapshot>
  readonly byId?: Record<string, SessionSummaryEntrySnapshot>
}

export interface FakeConfigForm {
  readonly getSnapshot: () => unknown
  readonly subscribe: (listener: () => void) => () => void
  readonly mutate: (ops: readonly unknown[], expectedRevision?: number) => Promise<boolean>
}

export interface FakeConfigFormsService {
  readonly get: (entryId: string) => unknown
}

export interface ApplyClientPluginOptions {
  readonly getSessionList?: () => SessionListSnapshot
  readonly getBinding?: (sessionId: string) => unknown
  readonly refreshProjections?: (sessionId: string) => Promise<void>
  readonly omitSessions?: boolean
  readonly configForms?: FakeConfigFormsService
  readonly connection?: Record<string, unknown>
  readonly omitOn?: boolean
  readonly locale?: ClientTestLocale
  readonly runtimeVersion?: string | null
  readonly registeredFactories?: readonly string[]
}

export interface ClientSlotHarness {
  readonly registeredSlots: readonly RegisteredSlotEntry[]
  readonly registeredUserTextRules: readonly UserTextRule<never>[]
  readonly registeredEventDefinitions: readonly ConversationNodeDefinition<never>[]
  readonly openedResources: readonly string[]
  readonly getActivitySource: () => RegisteredActivitySource | undefined
  readonly getSessionSubscriberCount: () => number
  readonly getLocaleSubscriberCount: () => number
  readonly notifySessionList: () => void
  readonly setLocale: (next: ClientTestLocale) => void
  readonly setFactoryRegistered: (name: string, registered: boolean) => void
  readonly createRenderFactorySlot: (
    renderRegistered: (name: string, props: Record<string, unknown>) => ReactNode,
  ) => (
    name: string,
    props: Record<string, unknown>,
    options?: { readonly fallback?: ReactNode },
  ) => ReactNode
  readonly emitCommandExecuted: (sessionId: string, name: string, result: unknown) => void
  readonly emitConnectionReset: () => void
  readonly disposeConnectionScope: () => void
  readonly disposeEffects: () => void
}

export function applyClientPlugin(options: ApplyClientPluginOptions = {}): ClientSlotHarness {
  const registeredSlots: RegisteredSlotEntry[] = []
  const registeredUserTextRules: Array<UserTextRule<never>> = []
  const registeredEventDefinitions: Array<ConversationNodeDefinition<never>> = []
  const openedResources: string[] = []
  const effectDisposers: Array<() => void> = []
  const sessionListeners = new Set<() => void>()
  const localeListeners = new Set<() => void>()
  const factories = new Set<string>(options.registeredFactories ?? [])
  const factoryListeners = new Map<string, Set<() => void>>()
  const factoryVersions = new Map<string, number>()
  const eventListeners = new Map<string, Set<(...args: unknown[]) => void>>()
  let registeredActivitySource: RegisteredActivitySource | undefined
  let disposeConnection: () => void = () => {}
  const getSessionList = options.getSessionList ?? (() => ({ projectionsBySession: {} }))
  let activeLocale = options.locale ?? 'en'
  let localeRevision = 1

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
    snapshot: (root?: string) => {
      if (root?.startsWith('factory:') === true) {
        const name = root.slice('factory:'.length)
        return factories.has(name) ? [{ key: root }] : []
      }
      return [...factories].map((name) => ({ key: `factory:${name}` }))
    },
  }

  const modulesService =
    options.runtimeVersion === null
      ? undefined
      : {
          version: 'client' as const,
          manifest: {
            rev: 'test-rev',
            release: { version: options.runtimeVersion ?? '0.3.0-rc.5' },
            modules: [],
            plugins: [],
          },
        }

  const mockCtx = {
    ...(modulesService !== undefined ? { modules: modulesService } : {}),
    get: (name: string) => (name === 'modules' ? modulesService : undefined),
    effect: collectEffect,
    ...(options.omitOn === true
      ? {}
      : {
          on: (eventName: string, listener: (...args: unknown[]) => void) => {
            let listeners = eventListeners.get(eventName)
            if (listeners === undefined) {
              listeners = new Set()
              eventListeners.set(eventName, listeners)
            }
            listeners.add(listener)
            const dispose = () => {
              const current = eventListeners.get(eventName)
              if (current === undefined) return false
              const removed = current.delete(listener)
              if (current.size === 0) eventListeners.delete(eventName)
              return removed
            }
            effectDisposers.push(() => {
              dispose()
            })
            return dispose
          },
        }),
    locale: {
      register: () => () => {},
      bind: () => (key: string) => createClientTranslator(activeLocale)(key as never),
      getSnapshot: () => ({ active: activeLocale, locales: [], revision: localeRevision }),
      subscribe: (listener: () => void) => {
        localeListeners.add(listener)
        return () => {
          localeListeners.delete(listener)
        }
      },
    },
    slots: slotRegistry,
    inject: (deps: readonly string[], fn: (scope: Record<string, unknown>) => void) => {
      if (deps.includes('configForms')) {
        if (options.configForms === undefined) return () => {}
        const scopeDisposers: Array<() => void> = []
        const scopeEffect = (effectFn: () => (() => void) | void) => {
          const result = effectFn()
          if (typeof result === 'function') {
            scopeDisposers.push(result)
            effectDisposers.push(result)
          }
          return result
        }
        fn({
          configForms: options.configForms,
          effect: scopeEffect,
          get: (name: string) => (name === 'configForms' ? options.configForms : undefined),
        })
        return {
          dispose: () => {
            for (const dispose of scopeDisposers.splice(0, scopeDisposers.length)) {
              dispose()
            }
          },
        }
      }
      if (deps.includes('connection')) {
        if (options.connection === undefined) return () => {}
        const scopeDisposers: Array<() => void> = []
        const scopeEffect = (effectFn: () => (() => void) | void) => {
          const result = effectFn()
          if (typeof result === 'function') {
            scopeDisposers.push(result)
            effectDisposers.push(result)
          }
          return result
        }
        fn({
          connection: options.connection,
          effect: scopeEffect,
          get: (name: string) => (name === 'connection' ? options.connection : undefined),
        })
        disposeConnection = () => {
          for (const dispose of scopeDisposers.splice(0, scopeDisposers.length)) {
            dispose()
          }
        }
        return { dispose: disposeConnection }
      }
      if (options.omitSessions === true && deps.includes('sessions')) {
        return () => {}
      }
      const sessionsService =
        options.omitSessions === true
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
              ...(options.refreshProjections !== undefined
                ? { refreshProjections: options.refreshProjections }
                : {}),
              ...(options.getBinding !== undefined ? { binding: options.getBinding } : {}),
            }
      const sessionPanelActivities = {
        register: (source: RegisteredActivitySource) => {
          registeredActivitySource = source
          return () => {}
        },
      }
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
        get: (name: string) => {
          if (name === 'sessions') return sessionsService
          if (name === 'sessionPanelActivities') return sessionPanelActivities
          return undefined
        },
        sessionPanelActivities,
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
    getSessionSubscriberCount: () => sessionListeners.size,
    getLocaleSubscriberCount: () => localeListeners.size,
    notifySessionList: () => {
      for (const listener of [...sessionListeners]) {
        listener()
      }
    },
    setLocale: (next: ClientTestLocale) => {
      if (next === activeLocale) return
      activeLocale = next
      localeRevision += 1
      for (const listener of [...localeListeners]) {
        listener()
      }
    },
    setFactoryRegistered: (name: string, registered: boolean) => {
      const had = factories.has(name)
      if (registered) factories.add(name)
      else factories.delete(name)
      if (had === registered) return
      factoryVersions.set(name, (factoryVersions.get(name) ?? 0) + 1)
      for (const listener of [...(factoryListeners.get(name) ?? [])]) {
        listener()
      }
    },
    createRenderFactorySlot: (renderRegistered) => {
      function TestFactoryOutlet({
        name,
        props,
        fallback,
      }: {
        readonly name: string
        readonly props: Record<string, unknown>
        readonly fallback?: ReactNode | undefined
      }) {
        useSyncExternalStore(
          (listener) => {
            let listeners = factoryListeners.get(name)
            if (listeners === undefined) {
              listeners = new Set()
              factoryListeners.set(name, listeners)
            }
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
          () => factoryVersions.get(name) ?? 0,
        )
        if (!factories.has(name)) return fallback ?? null
        return renderRegistered(name, props)
      }
      return (name, props, opts) =>
        createElement(TestFactoryOutlet, { name, props, fallback: opts?.fallback })
    },
    emitCommandExecuted: (sessionId: string, name: string, result: unknown) => {
      const listeners = eventListeners.get('command/executed')
      if (listeners === undefined) return
      for (const listener of [...listeners]) {
        listener(sessionId, name, result)
      }
    },
    emitConnectionReset: () => {
      const listeners = eventListeners.get('connection/reset')
      if (listeners === undefined) return
      for (const listener of [...listeners]) {
        listener()
      }
    },
    disposeConnectionScope: () => {
      disposeConnection()
    },
    disposeEffects: () => {
      for (const dispose of effectDisposers.splice(0, effectDisposers.length)) {
        dispose()
      }
    },
  }
}
