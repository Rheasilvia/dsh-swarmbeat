import type { Context as ClientContext } from '@deepseek-ai/cordis'
import {
  SWARM_PRIMARY_COMMAND,
  SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE,
  SWARM_TELL_COMMAND,
  SwarmModelsApiResponseSchema,
  type SwarmExecutorModelConfig,
  type SwarmSessionExecutorSnapshot,
} from '@shared'
import {
  IDLE_SWARM_SESSION_EXECUTOR,
  IDLE_SWARM_SETTINGS_CATALOG,
  type SwarmExecutorSaveResult,
  type SwarmSessionExecutorState,
  type SwarmSettingsCatalogState,
} from '@client/features/session/settings/catalog'
import {
  extractUserOverrides,
  normalizeSwarmSettingsValues,
  UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsFormStatus,
  type SwarmSettingsMutationOp,
} from '@client/features/session/settings/draft'
import { isBlankSession, notifyScopedComposer } from './composer.ts'
import { createAbortSlot, createExecutorClient, fetchJson } from './executor.ts'
import { disposeOptionalHandle, isRecord, readOptionalService } from './projection.ts'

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

export interface SwarmSettingsControllerSnapshot {
  readonly openSessionId: string | null
  readonly openSeq: number
  readonly form: SwarmSettingsFormSnapshot
  readonly catalog: SwarmSettingsCatalogState
  readonly executor: SwarmSessionExecutorState
}

export interface SwarmSettingsController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => SwarmSettingsControllerSnapshot
  readonly reloadCatalog: () => void
  readonly reloadExecutor: () => void
  readonly saveExecutor: (
    choice: SwarmExecutorModelConfig,
    expected: Pick<SwarmSessionExecutorSnapshot, 'createdAt' | 'rev'>,
  ) => Promise<SwarmExecutorSaveResult>
  readonly close: (sessionId?: string) => void
  readonly mutate: (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
  readonly dispose: () => void
}

function parseDshFormSnapshot(raw: unknown): SwarmSettingsFormSnapshot {
  if (!isRecord(raw)) return UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT
  const s = raw['status']
  const status: SwarmSettingsFormStatus =
    s === 'loading' || s === 'ready' || s === 'unavailable' ? s : 'unavailable'
  const rawRev = raw['revision']
  return {
    status,
    value:
      status === 'ready' && isRecord(raw['value'])
        ? normalizeSwarmSettingsValues(raw['value'])
        : undefined,
    base: isRecord(raw['base']) ? normalizeSwarmSettingsValues(raw['base']) : undefined,
    user: isRecord(raw['user']) ? extractUserOverrides(raw['user']) : undefined,
    revision: typeof rawRev === 'number' && Number.isFinite(rawRev) ? rawRev : undefined,
    writable: typeof raw['writable'] === 'boolean' ? raw['writable'] : false,
  }
}

export function createSwarmSettingsController(
  ctx: ClientContext,
  onActivationExecuted?: (sessionId: string) => void,
  onTellSent?: (sessionId: string, text: string) => void,
): SwarmSettingsController {
  const listeners = new Set<() => void>()
  let activeForm: DshConfigFormHandle | null = null
  let unsubscribeForm: (() => void) | null = null
  const catalogSlot = createAbortSlot()
  let disposed = false
  let state: SwarmSettingsControllerSnapshot = {
    openSessionId: null,
    openSeq: 0,
    form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
    catalog: IDLE_SWARM_SETTINGS_CATALOG,
    executor: IDLE_SWARM_SESSION_EXECUTOR,
  }

  const notify = (): void => {
    for (const listener of [...listeners]) listener()
  }

  const executorClient = createExecutorClient({
    isActive: (sessionId) => !disposed && state.openSessionId === sessionId,
    getState: () => state.executor,
    setState: (executor) => {
      state = { ...state, executor }
      notify()
    },
  })

  const fetchCatalog = (): void => {
    if (disposed || typeof globalThis.fetch !== 'function') return
    const req = catalogSlot.next()
    state = { ...state, catalog: { ...state.catalog, status: 'loading', error: false } }
    notify()
    void fetchJson(MODELS_ENDPOINT, SwarmModelsApiResponseSchema, req.signal)
      .then((parsed) => {
        if (disposed || !req.ok() || state.openSessionId === null) return
        req.done()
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
        if (disposed || !req.ok() || state.openSessionId === null) return
        req.done()
        state = {
          ...state,
          catalog: { status: 'error', models: [], unavailableProviders: [], error: true },
        }
        notify()
      })
  }

  const detachForm = (): void => {
    const prev = unsubscribeForm
    unsubscribeForm = null
    activeForm = null
    prev?.()
    if (state.form.status !== 'unavailable') {
      state = { ...state, form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT }
      notify()
    }
  }

  const onEvent =
    isRecord(ctx) && typeof ctx['on'] === 'function'
      ? (ctx['on'] as (event: string, listener: (...args: unknown[]) => void) => unknown).bind(ctx)
      : null

  const offCmd = onEvent?.('command/executed', (sessionId, name, result) => {
    if (disposed || typeof sessionId !== 'string' || !sessionId || !isRecord(result)) return
    if (name === SWARM_TELL_COMMAND && typeof result['text'] === 'string') {
      if (result['kind'] === 'success') onTellSent?.(sessionId, result['text'])
      if (result['kind'] === 'error' && isBlankSession(ctx, sessionId)) {
        notifyScopedComposer(ctx, sessionId, 'error', result['text'])
      }
      return
    }
    if (name !== SWARM_PRIMARY_COMMAND || result['kind'] !== 'success') return
    if (result['text'] !== SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE) {
      onActivationExecuted?.(sessionId)
      return
    }
    const sameOpen = state.openSessionId === sessionId
    if (!sameOpen) executorClient.abort()
    state = { ...state, openSessionId: sessionId, openSeq: state.openSeq + 1 }
    fetchCatalog()
    executorClient.load(sessionId, !sameOpen)
  })

  const offReset = onEvent?.('connection/reset', () => {
    if (disposed || state.openSessionId === null) return
    fetchCatalog()
    executorClient.load(state.openSessionId, false)
  })

  ctx.effect(() => () => {
    disposeOptionalHandle(offCmd)
    disposeOptionalHandle(offReset)
  })

  const injectHandle: unknown = ctx.inject(['configForms'], (scope) => {
    if (disposed) return
    const svc = readOptionalService(scope, 'configForms')
    if (!isRecord(svc) || typeof svc['get'] !== 'function') return
    const rawForm = (svc['get'] as (id: string) => unknown)(SWARM_SETTINGS_ENTRY_ID)
    if (
      !isRecord(rawForm) ||
      typeof rawForm['getSnapshot'] !== 'function' ||
      typeof rawForm['subscribe'] !== 'function' ||
      typeof rawForm['mutate'] !== 'function'
    ) {
      return
    }
    const handle = rawForm as unknown as DshConfigFormHandle
    activeForm = handle
    const syncForm = () => {
      state = { ...state, form: parseDshFormSnapshot(handle.getSnapshot()) }
      notify()
    }
    syncForm()
    const rawUnsub = handle.subscribe(() => {
      if (!disposed && activeForm === handle) syncForm()
    })
    unsubscribeForm = typeof rawUnsub === 'function' ? (rawUnsub as () => void) : null
    scope.effect(() => () => detachForm())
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
    reloadExecutor: () => {
      if (state.openSessionId !== null) executorClient.load(state.openSessionId, false)
    },
    saveExecutor: (choice, expected) =>
      disposed || state.openSessionId === null
        ? Promise.resolve('failed')
        : executorClient.save(state.openSessionId, choice, expected),
    close: (sessionId) => {
      if (
        state.openSessionId === null ||
        (sessionId !== undefined && state.openSessionId !== sessionId)
      ) {
        return
      }
      catalogSlot.abort()
      executorClient.abort()
      state = { ...state, openSessionId: null, executor: IDLE_SWARM_SESSION_EXECUTOR }
      notify()
    },
    mutate: async (ops, expectedRevision) => {
      if (disposed || activeForm === null) return false
      const wire = ops.map((op) =>
        op.op === 'set'
          ? { op: 'set' as const, path: [...op.path], value: op.value }
          : { op: 'unset' as const, path: [...op.path] },
      )
      return (await activeForm.mutate(wire, expectedRevision)) === true
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      catalogSlot.abort()
      executorClient.abort()
      disposeOptionalHandle(offCmd)
      disposeOptionalHandle(offReset)
      detachForm()
      disposeOptionalHandle(injectHandle)
      state = {
        ...state,
        openSessionId: null,
        form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
        catalog: IDLE_SWARM_SETTINGS_CATALOG,
        executor: IDLE_SWARM_SESSION_EXECUTOR,
      }
      listeners.clear()
    },
  }
}
