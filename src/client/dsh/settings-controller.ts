import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { SWARM_PRIMARY_COMMAND, SWARM_SETTINGS_COMMAND_SUCCESS_MESSAGE } from '@shared'
import {
  extractUserOverrides,
  normalizeSwarmSettingsValues,
  UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsFormStatus,
  type SwarmSettingsMutationOp,
} from '@client/features/session/settings-draft'
import { isRecord } from './host-state.ts'

const SWARM_SETTINGS_ENTRY_ID = 'swarmbeat'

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

interface CommandExecutedBus {
  readonly on: (
    event: 'command/executed',
    listener: (sessionId: unknown, name: unknown, result: unknown) => void,
  ) => unknown
}

export interface SwarmSettingsControllerSnapshot {
  readonly openSessionId: string | null
  readonly openSeq: number
  readonly form: SwarmSettingsFormSnapshot
}

export interface SwarmSettingsController {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => SwarmSettingsControllerSnapshot
  readonly close: (sessionId?: string) => void
  readonly mutate: (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision?: number,
  ) => Promise<boolean>
  readonly dispose: () => void
}

function isCommandExecutedBus(ctx: unknown): ctx is CommandExecutedBus {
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

function readOptionalConfigForms(scope: unknown): unknown {
  if (!isRecord(scope)) return undefined
  if (typeof scope['get'] === 'function') {
    const direct: unknown = (scope['get'] as (name: string) => unknown).call(scope, 'configForms')
    if (direct !== undefined) return direct
  }
  const reflect = scope['reflect']
  if (isRecord(reflect) && typeof reflect['get'] === 'function') {
    const reflected: unknown = (reflect['get'] as (name: string) => unknown)('configForms')
    if (reflected !== undefined) return reflected
  }
  return Object.hasOwn(scope, 'configForms') ? scope['configForms'] : undefined
}

function disposeOptionalHandle(handle: unknown): void {
  if (typeof handle === 'function') {
    ;(handle as () => void)()
    return
  }
  if (isRecord(handle) && typeof handle['dispose'] === 'function') {
    ;(handle['dispose'] as () => void)()
  }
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
  let disposed = false
  let state: SwarmSettingsControllerSnapshot = {
    openSessionId: null,
    openSeq: 0,
    form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
  }

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener()
    }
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

  const commandListenerDisposer = isCommandExecutedBus(ctx)
    ? ctx.on('command/executed', (sessionId, name, result) => {
        if (disposed || !isMatchingSettingsCommandExecution(sessionId, name, result)) return
        state = {
          ...state,
          openSessionId: sessionId,
          openSeq: state.openSeq + 1,
        }
        notify()
      })
    : undefined

  ctx.effect(
    () => () => {
      disposeOptionalHandle(commandListenerDisposer)
    },
    'dsh-swarmbeat: command/executed listener',
  )

  const injectHandle: unknown = ctx.inject(['configForms'], (scope) => {
    if (disposed) return
    const rawService = readOptionalConfigForms(scope)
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
    close: (sessionId) => {
      if (state.openSessionId === null) return
      if (sessionId !== undefined && state.openSessionId !== sessionId) return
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
      disposeOptionalHandle(commandListenerDisposer)
      detachForm()
      disposeOptionalHandle(injectHandle)
      state = {
        ...state,
        openSessionId: null,
        form: UNAVAILABLE_SWARM_SETTINGS_SNAPSHOT,
      }
      listeners.clear()
    },
  }
}
