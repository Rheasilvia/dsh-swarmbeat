import type { Context as ClientContext } from '@deepseek-ai/cordis'
import {
  SWARM_PRIMARY_COMMAND,
  SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
  SwarmModelsApiResponseSchema,
} from '@shared'
import {
  IDLE_SWARM_SETTINGS_CATALOG,
  type SwarmSettingsCatalogState,
} from '@client/features/session/executor-catalog'
import {
  extractUserOverrides,
  normalizeSwarmSettingsValues,
  UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsFormStatus,
  type SwarmSettingsMutationOp,
} from '@client/features/session/settings-draft'
import { disposeOptionalHandle, isRecord, readOptionalService } from './host-state.ts'

const SWARM_SETTINGS_ENTRY_ID = 'swarmbeat'
const MODELS_ENDPOINT = '/api/agy-swarm/models'

interface DshSettingsPathOp {
  readonly op: 'set' | 'unset'
  readonly path: string[]
  readonly value?: boolean | number | string
}

interface DshConfigFormHandle {
  readonly getSnapshot: () => unknown
  readonly subscribe: (listener: () => void) => unknown
  readonly mutate: (ops: readonly DshSettingsPathOp[], expectedRevision?: number) => unknown
}

interface DshConfigFormsService {
  readonly get: (entryId: string) => unknown
}

interface EventBus {
  readonly on: (event: string, listener: (...args: unknown[]) => void) => unknown
}

export interface SwarmSettingsControllerSnapshot {
  readonly openSessionId: string | null
  readonly openSeq: number
  readonly form: SwarmSettingsFormSnapshot
  readonly catalog: SwarmSettingsCatalogState
}

export interface SwarmSettingsController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => SwarmSettingsControllerSnapshot
  readonly reloadCatalog: () => void
  readonly close: (sessionId?: string) => void
  readonly mutate: (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
  readonly dispose: () => void
}

function isEventBus(ctx: unknown): ctx is EventBus {
  return isRecord(ctx) && typeof ctx['on'] === 'function'
}

function isDshConfigFormsService(service: unknown): service is DshConfigFormsService {
  return isRecord(service) && typeof service['get'] === 'function'
}

function isDshConfigFormHandle(handle: unknown): handle is DshConfigFormHandle {
  return (
    isRecord(handle) &&
    typeof handle['getSnapshot'] === 'function' &&
    typeof handle['subscribe'] === 'function' &&
    typeof handle['mutate'] === 'function'
  )
}

function isFormStatus(value: unknown): value is SwarmSettingsFormStatus {
  return value === 'loading' || value === 'ready' || value === 'unavailable'
}

function parseDshFormSnapshot(raw: unknown): SwarmSettingsFormSnapshot {
  if (!isRecord(raw)) return UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT
  const status = isFormStatus(raw['status']) ? raw['status'] : 'unavailable'
  const rawValue = raw['value']
  const value =
    status === 'ready' && isRecord(rawValue) ? normalizeSwarmSettingsValues(rawValue) : undefined
  const rawBase = raw['base']
  const base = isRecord(rawBase) ? normalizeSwarmSettingsValues(rawBase) : undefined
  const rawUser = raw['user']
  const user = isRecord(rawUser) ? extractUserOverrides(rawUser) : undefined
  const rawRevision = raw['revision']
  const revision =
    typeof rawRevision === 'number' && Number.isFinite(rawRevision) ? rawRevision : undefined
  const writable = typeof raw['writable'] === 'boolean' ? raw['writable'] : false
  return {
    status,
    value,
    base,
    user,
    revision,
    writable,
  }
}

function isMatchingSettingsCommandExecution(
  sessionId: unknown,
  name: unknown,
  result: unknown,
): sessionId is string {
  return (
    typeof sessionId === 'string' &&
    sessionId.length > 0 &&
    name === SWARM_PRIMARY_COMMAND &&
    isRecord(result) &&
    result['kind'] === 'success' &&
    result['text'] === SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE
  )
}

function toWireMutationOps(ops: readonly SwarmSettingsMutationOp[]): readonly DshSettingsPathOp[] {
  return ops.map((op) =>
    op.op === 'set'
      ? { op: 'set', path: [...op.path], value: op.value }
      : { op: 'unset', path: [...op.path] },
  )
}

export function createSwarmSettingsController(ctx: ClientContext): SwarmSettingsController {
  const listeners = new Set<() => void>()
  let activeForm: DshConfigFormHandle | null = null
  let unsubscribeForm: (() => void) | null = null
  let catalogAbort: AbortController | null = null
  let catalogSeq = 0
  let disposed = false
  let state: SwarmSettingsControllerSnapshot = {
    openSessionId: null,
    openSeq: 0,
    form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
    catalog: IDLE_SWARM_SETTINGS_CATALOG,
  }

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener()
    }
  }

  const abortCatalogFetch = (): void => {
    catalogSeq += 1
    catalogAbort?.abort()
    catalogAbort = null
  }

  const fetchCatalog = (): void => {
    if (disposed || typeof globalThis.fetch !== 'function') return
    abortCatalogFetch()
    const seq = catalogSeq
    const controller = new AbortController()
    catalogAbort = controller
    state = {
      ...state,
      catalog: {
        ...state.catalog,
        status: 'loading',
        error: false,
      },
    }
    notify()
    void globalThis
      .fetch(MODELS_ENDPOINT, { method: 'GET', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
        return SwarmModelsApiResponseSchema.parse(await response.json())
      })
      .then((parsed) => {
        if (disposed || seq !== catalogSeq || state.openSessionId === null) return
        catalogAbort = null
        state = {
          ...state,
          catalog: {
            status: 'ready',
            models: parsed.models,
            unavailableProviders: parsed.unavailable_providers ?? [],
            error: false,
          },
        }
        notify()
      })
      .catch(() => {
        if (disposed || seq !== catalogSeq || state.openSessionId === null) return
        catalogAbort = null
        state = {
          ...state,
          catalog: {
            status: 'error',
            models: [],
            unavailableProviders: [],
            error: true,
          },
        }
        notify()
      })
  }

  const updateFormSnapshot = (nextForm: SwarmSettingsFormSnapshot): void => {
    state = { ...state, form: nextForm }
    notify()
  }

  const detachForm = (): void => {
    const prevUnsubscribe = unsubscribeForm
    unsubscribeForm = null
    activeForm = null
    prevUnsubscribe?.()
    if (state.form.status !== 'unavailable') {
      updateFormSnapshot(UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT)
    }
  }

  const commandListenerDisposer = isEventBus(ctx)
    ? ctx.on('command/executed', (sessionId, name, result) => {
        if (disposed || !isMatchingSettingsCommandExecution(sessionId, name, result)) return
        state = {
          ...state,
          openSessionId: sessionId,
          openSeq: state.openSeq + 1,
        }
        fetchCatalog()
      })
    : undefined

  const resetListenerDisposer = isEventBus(ctx)
    ? ctx.on('connection/reset', () => {
        if (disposed || state.openSessionId === null) return
        fetchCatalog()
      })
    : undefined

  ctx.effect(
    () => () => {
      disposeOptionalHandle(commandListenerDisposer)
      disposeOptionalHandle(resetListenerDisposer)
    },
    'dsh-swarmbeat: settings listeners',
  )

  const injectHandle: unknown = ctx.inject(['configForms'], (scope) => {
    if (disposed) return
    const rawService = readOptionalService(scope, 'configForms')
    if (!isDshConfigFormsService(rawService)) return
    const rawForm = rawService.get(SWARM_SETTINGS_ENTRY_ID)
    if (!isDshConfigFormHandle(rawForm)) return
    activeForm = rawForm
    updateFormSnapshot(parseDshFormSnapshot(rawForm.getSnapshot()))
    const rawUnsubscribe = rawForm.subscribe(() => {
      if (disposed || activeForm !== rawForm) return
      updateFormSnapshot(parseDshFormSnapshot(rawForm.getSnapshot()))
    })
    unsubscribeForm = typeof rawUnsubscribe === 'function' ? (rawUnsubscribe as () => void) : null
    scope.effect(
      () => () => {
        detachForm()
      },
      'dsh-swarmbeat: configForms form subscription',
    )
  })

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => state,
    reloadCatalog: () => {
      if (state.openSessionId !== null) fetchCatalog()
    },
    close: (sessionId) => {
      if (state.openSessionId === null) return
      if (sessionId !== undefined && state.openSessionId !== sessionId) return
      abortCatalogFetch()
      state = { ...state, openSessionId: null }
      notify()
    },
    mutate: async (ops, expectedRevision) => {
      if (disposed || activeForm === null) return false
      const result: unknown = await activeForm.mutate(toWireMutationOps(ops), expectedRevision)
      return result === true
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      abortCatalogFetch()
      disposeOptionalHandle(commandListenerDisposer)
      disposeOptionalHandle(resetListenerDisposer)
      detachForm()
      disposeOptionalHandle(injectHandle)
      state = {
        ...state,
        openSessionId: null,
        form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
        catalog: IDLE_SWARM_SETTINGS_CATALOG,
      }
      listeners.clear()
    },
  }
}
