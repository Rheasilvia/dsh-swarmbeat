import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  resolvePublicRole,
  selectMentionableMembers,
  selectTellableMembers,
  SWARM_TELL_COMMAND,
  type SwarmMemberView,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  clearBareCommandDraft,
  dismissScopedCommandPopup,
  isBlankSession,
  notifyScopedComposer,
  setScopedCommandDraft,
  type ComposerBridge,
} from './composer.ts'
import type { SwarmLiveStore } from './live.ts'
import { isRecord, readOptionalService } from './projection.ts'

interface TriggerSessionProjection {
  readonly sessionId: string
}

interface TriggerCandidateItem {
  readonly name: string
  readonly label?: string
  readonly description?: string
  readonly icon?: 'session'
  readonly section?: string
  readonly value?: string
}

interface TriggerCandidateQuery {
  readonly query: string
  readonly quoted?: boolean
  readonly signal: AbortSignal
}

interface TriggerPickEvent {
  readonly candidate: TriggerCandidateItem
  readonly session: TriggerSessionProjection
}

interface TriggerSourceRegistration {
  readonly trigger: '@'
  readonly name: string
  readonly order?: number
  readonly showGroupTitle?: boolean
  readonly candidates: (
    session: TriggerSessionProjection,
    req: TriggerCandidateQuery,
  ) => Promise<readonly TriggerCandidateItem[]>
  readonly onPick: (pick: TriggerPickEvent) => { readonly text: string } | undefined
  readonly warm?: (session: TriggerSessionProjection) => void
  readonly lexicon?: (session: TriggerSessionProjection) => readonly string[] | undefined
  readonly subscribeLexicon?: (
    session: TriggerSessionProjection,
    listener: () => void,
  ) => () => void
}

interface InputTriggersHandle {
  readonly registerSource: (source: TriggerSourceRegistration) => () => void
  readonly sessionOf?: (actx: unknown) => unknown
}

interface CommandSelectOption {
  readonly id: string
  readonly label: string
  readonly detail?: string
}

type CommandUiSpec =
  | {
      readonly kind: 'action'
      readonly run: (session: TriggerSessionProjection) => void
    }
  | {
      readonly kind: 'popupSelect'
      readonly searchLabels: () => {
        readonly placeholder: string
        readonly empty: string
        readonly noResults: string
      }
      readonly options: (
        session: TriggerSessionProjection,
        signal: AbortSignal,
      ) => Promise<readonly CommandSelectOption[]>
      readonly onSelect: (
        option: CommandSelectOption,
        session: TriggerSessionProjection,
      ) => void | Promise<void>
    }

interface CommandDecorationRegistration {
  readonly name: string
  readonly available: (session: TriggerSessionProjection) => boolean
  readonly ui: CommandUiSpec
}

interface CommandUiHandle {
  readonly decorate: (decoration: CommandDecorationRegistration) => () => void
}

type DynamicInjectResult = { readonly dispose?: () => void } | (() => void) | undefined

const SWARM_MENTION_SOURCE_NAME = 'swarmbeat'
const SWARM_MENTION_SOURCE_ORDER = -10
const SNAPSHOT_WAIT_MS = 1_500

function isInputTriggersHandle(value: unknown): value is InputTriggersHandle {
  return isRecord(value) && typeof value['registerSource'] === 'function'
}

function isCommandUiHandle(value: unknown): value is CommandUiHandle {
  return isRecord(value) && typeof value['decorate'] === 'function'
}

function disposeDynamic(handle: DynamicInjectResult): void {
  if (typeof handle === 'function') {
    handle()
    return
  }
  if (isRecord(handle) && typeof handle['dispose'] === 'function') {
    ;(handle['dispose'] as () => void).call(handle)
  }
}

function injectOptionalClientService<T>(
  ctx: ClientContext,
  serviceName: string,
  guard: (value: unknown) => value is T,
  onReady: (service: T, scope: ClientContext) => () => void,
): () => void {
  const ctxRecord = ctx as unknown as Record<string, unknown>
  const injectFn = ctxRecord['inject']
  if (typeof injectFn !== 'function') {
    const direct = readOptionalService(ctx, serviceName)
    return guard(direct) ? onReady(direct, ctx) : () => undefined
  }
  let innerDispose: (() => void) | null = null
  const handle = (
    injectFn as (deps: readonly string[], fn: (scope: ClientContext) => void) => DynamicInjectResult
  ).call(ctx, [serviceName], (scope) => {
    const service = readOptionalService(scope, serviceName) ?? readOptionalService(ctx, serviceName)
    if (!guard(service)) return
    innerDispose?.()
    innerDispose = onReady(service, scope)
    const scopeRecord = scope as unknown as Record<string, unknown>
    if (typeof scopeRecord['effect'] === 'function') {
      ;(scopeRecord['effect'] as (fn: () => () => void) => void).call(scope, () => () => {
        innerDispose?.()
        innerDispose = null
      })
    }
  })
  return () => {
    innerDispose?.()
    innerDispose = null
    disposeDynamic(handle)
  }
}

function formatMemberDescription(member: SwarmMemberView, t: Translate<SwarmLocaleKey>): string {
  const roleKey = `role.${resolvePublicRole(member)}` as SwarmLocaleKey
  const stateKey = `state.${member.state}` as SwarmLocaleKey
  const postTag = member.last_post.split(/\s+/u)[0] ?? ''
  const base = `${t(roleKey)} · ${t(stateKey)}`
  return postTag.startsWith('#') ? `${base} · ${postTag}` : base
}

function matchesQuery(member: SwarmMemberView, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase()
  if (query.length === 0) return true
  const name = member.name.toLowerCase()
  if (name.includes(query)) return true
  const role = resolvePublicRole(member).toLowerCase()
  if (role.includes(query)) return true
  let pos = 0
  for (const ch of query) {
    const found = name.indexOf(ch, pos)
    if (found === -1) return false
    pos = found + 1
  }
  return true
}

function waitForSnapshot(
  liveStore: SwarmLiveStore,
  sessionId: string,
  signal: AbortSignal,
): Promise<SwarmProjectionSnapshot | null> {
  if (liveStore.isLoaded(sessionId) || signal.aborted) {
    return Promise.resolve(liveStore.getSnapshot(sessionId))
  }
  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: SwarmProjectionSnapshot | null): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
      resolve(value)
    }
    const onAbort = (): void => finish(null)
    const unsubscribe = liveStore.subscribe(sessionId, () => {
      if (liveStore.isLoaded(sessionId)) finish(liveStore.getSnapshot(sessionId))
    })
    signal.addEventListener('abort', onAbort, { once: true })
    liveStore.refresh(sessionId)
    timer = setTimeout(() => finish(liveStore.getSnapshot(sessionId)), SNAPSHOT_WAIT_MS)
  })
}

function tellUnavailableMessage(
  snapshot: SwarmProjectionSnapshot | null,
  t: Translate<SwarmLocaleKey>,
): string | null {
  if (snapshot === null) return t('trigger.tellNoSwarm')
  if (snapshot.finished) return t('trigger.tellFinished')
  if (selectTellableMembers(snapshot.members).length === 0) return t('trigger.tellEmpty')
  return null
}

export function registerSwarmInputTriggers(options: {
  readonly ctx: ClientContext
  readonly liveStore: SwarmLiveStore
  readonly composerBridge: ComposerBridge
  readonly t: Translate<SwarmLocaleKey>
}): () => void {
  const { ctx, liveStore, composerBridge, t } = options

  const disposeAtSource = injectOptionalClientService(
    ctx,
    'inputTriggers',
    isInputTriggersHandle,
    (inputTriggers) =>
      inputTriggers.registerSource({
        trigger: '@',
        name: SWARM_MENTION_SOURCE_NAME,
        order: SWARM_MENTION_SOURCE_ORDER,
        showGroupTitle: true,
        warm: (session) => {
          if (!liveStore.isLoaded(session.sessionId)) {
            liveStore.refresh(session.sessionId)
          }
        },
        candidates: async (session, req) => {
          if (req.signal.aborted || req.quoted === true) return []
          const snapshot = liveStore.isLoaded(session.sessionId)
            ? liveStore.getSnapshot(session.sessionId)
            : await waitForSnapshot(liveStore, session.sessionId, req.signal)
          if (req.signal.aborted || snapshot === null) return []
          const members = selectMentionableMembers(snapshot.members).filter((member) =>
            matchesQuery(member, req.query),
          )
          const section = t('trigger.groupTitle')
          return members.map((member) => ({
            name: member.name,
            label: member.name,
            description: formatMemberDescription(member, t),
            icon: 'session' as const,
            section,
            value: member.name,
          }))
        },
        onPick: (pick) => {
          const name = pick.candidate.value ?? pick.candidate.name
          return name.length > 0 ? { text: `@${name} ` } : undefined
        },
        lexicon: (session) => {
          const snapshot = liveStore.getSnapshot(session.sessionId)
          if (snapshot === null) return undefined
          return selectMentionableMembers(snapshot.members).map((member) => member.name)
        },
        subscribeLexicon: (session, listener) => liveStore.subscribe(session.sessionId, listener),
      }),
  )

  const disposeTellDecoration = injectOptionalClientService(
    ctx,
    'commandUi',
    isCommandUiHandle,
    (commandUi) => {
      let pendingError: string | null = null
      const popupSelectUi: CommandUiSpec = {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: t('trigger.tellSearchPlaceholder'),
          empty: t('trigger.tellEmpty'),
          noResults: t('trigger.tellNoResults'),
        }),
        options: async (session, signal) => {
          const snapshot = await waitForSnapshot(liveStore, session.sessionId, signal)
          if (signal.aborted) return []
          const reason = tellUnavailableMessage(snapshot, t)
          if (reason !== null) {
            dismissScopedCommandPopup(ctx, session.sessionId)
            clearBareCommandDraft(ctx, session.sessionId, SWARM_TELL_COMMAND)
            notifyScopedComposer(ctx, session.sessionId, 'error', reason)
            return []
          }
          return selectTellableMembers(snapshot!.members).map((member) => ({
            id: member.name,
            label: member.name,
            detail: formatMemberDescription(member, t),
          }))
        },
        onSelect: (option, session) =>
          setScopedCommandDraft(
            ctx,
            composerBridge,
            session.sessionId,
            SWARM_TELL_COMMAND,
            `${option.id} `,
          ),
      }
      return commandUi.decorate({
        name: SWARM_TELL_COMMAND,
        available: (session) => {
          if (isBlankSession(ctx, session.sessionId)) {
            pendingError = t('trigger.tellNoSwarm')
            return true
          }
          if (!liveStore.isLoaded(session.sessionId)) {
            pendingError = null
            liveStore.refresh(session.sessionId)
            return true
          }
          pendingError = tellUnavailableMessage(liveStore.getSnapshot(session.sessionId), t)
          return true
        },
        get ui(): CommandUiSpec {
          if (pendingError !== null) {
            const reason = pendingError
            return {
              kind: 'action',
              run: (session) => {
                notifyScopedComposer(ctx, session.sessionId, 'error', reason)
              },
            }
          }
          return popupSelectUi
        },
      })
    },
  )

  return () => {
    disposeTellDecoration()
    disposeAtSource()
  }
}
