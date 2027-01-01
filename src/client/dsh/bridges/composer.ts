import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formatStageRevision, type StageArtifactView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { isRecord, readOptionalService } from './projection.ts'

export interface StageArtifactCitation {
  readonly initialDraft: string
  readonly appendToken: string
  readonly target: string
}

export interface ComposerReferenceTarget {
  readonly insertReference: (citation: StageArtifactCitation) => void
  readonly setCommandDraft?: (commandToken: string, argsText: string) => void
}

export interface ComposerBridge {
  readonly register: (key: string, target: ComposerReferenceTarget) => () => void
  readonly insertReference: (keys: readonly string[], citation: StageArtifactCitation) => boolean
  readonly setCommandDraft: (
    keys: readonly string[],
    commandToken: string,
    argsText: string,
  ) => boolean
}

export function buildStageArtifactCitation(
  artifact: Pick<StageArtifactView, 'target' | 'member' | 'revision'>,
  t: Translate<SwarmLocaleKey>,
): StageArtifactCitation {
  const context = `${formatStageRevision(artifact.revision)}, @${artifact.member}`
  const initialDraft = t('stage.citeTemplate')
    .replace('{target}', artifact.target)
    .replace('{context}', context)
  const appendToken = `\`${artifact.target}\` (${context})`
  return { initialDraft, appendToken, target: artifact.target }
}

export function findComposerCardFromAnchor(element: Element | null): Element | null {
  if (element === null) return null
  return (
    element.closest('[data-composer-card]') ??
    element.closest('[data-composer-overlay]')?.parentElement ??
    null
  )
}

export function focusComposerInputFromAnchor(element: Element | null): void {
  const inputEl = findComposerCardFromAnchor(element)?.querySelector('[data-composer-input]')
  if (inputEl instanceof HTMLElement) {
    inputEl.focus()
  }
}

function isDisabledOrComposingElement(el: Element): boolean {
  return el.closest('[aria-disabled="true"], [data-composer-composing]') !== null
}

export function hasFocusInsideComposer(scrollEl: HTMLElement): boolean {
  const active = scrollEl.ownerDocument.activeElement
  if (active === null || isDisabledOrComposingElement(scrollEl)) return false
  if (active instanceof Element && isDisabledOrComposingElement(active)) return false
  const inputEl = scrollEl.querySelector('[data-composer-input]')
  if (inputEl instanceof HTMLElement) {
    if (
      isDisabledOrComposingElement(inputEl) ||
      inputEl.hasAttribute('disabled') ||
      inputEl.getAttribute('contenteditable') === 'false'
    ) {
      return false
    }
    return inputEl.contains(active)
  }
  return scrollEl.contains(active)
}

export interface MountedComposerRegistry {
  readonly register: (sessionId: string) => () => void
  readonly has: (sessionId: string) => boolean
  readonly subscribe: (listener: () => void) => () => void
}

export function createMountedComposerRegistry(): MountedComposerRegistry {
  const counts = new Map<string, number>()
  const listeners = new Set<() => void>()

  const emit = (): void => {
    for (const listener of [...listeners]) {
      listener()
    }
  }

  return {
    register(sessionId) {
      if (sessionId.length === 0) return () => {}
      const prev = counts.get(sessionId) ?? 0
      counts.set(sessionId, prev + 1)
      if (prev === 0) emit()
      let released = false
      return () => {
        if (released) return
        released = true
        const current = counts.get(sessionId)
        if (current === undefined) return
        if (current <= 1) {
          counts.delete(sessionId)
          emit()
        } else {
          counts.set(sessionId, current - 1)
        }
      }
    },
    has(sessionId) {
      return (counts.get(sessionId) ?? 0) > 0
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function hasStageArtifactCitation(draft: string, citation: StageArtifactCitation): boolean {
  return draft.includes(citation.appendToken) || draft.includes(citation.initialDraft.trimEnd())
}

export function createComposerBridge(): ComposerBridge {
  const targets = new Map<string, ComposerReferenceTarget>()

  return {
    register(key, target) {
      if (key.length === 0) return () => undefined
      targets.set(key, target)
      return () => {
        if (targets.get(key) === target) {
          targets.delete(key)
        }
      }
    },
    insertReference(keys, citation) {
      for (const key of keys) {
        if (key.length === 0) continue
        const target = targets.get(key)
        if (target !== undefined) {
          target.insertReference(citation)
          return true
        }
      }
      return false
    },
    setCommandDraft(keys, commandToken, argsText) {
      for (const key of keys) {
        if (key.length === 0) continue
        const target = targets.get(key)
        if (target?.setCommandDraft !== undefined) {
          target.setCommandDraft(commandToken, argsText)
          return true
        }
      }
      return false
    },
  }
}

function readDraftRev(input: Record<string, unknown>): number | null {
  const state = input['state']
  if (!isRecord(state) || typeof state['getSnapshot'] !== 'function') return null
  const snap: unknown = (state['getSnapshot'] as () => unknown).call(state)
  return isRecord(snap) && typeof snap['draftRev'] === 'number' ? snap['draftRev'] : null
}

function readCaretEnd(input: Record<string, unknown>): number | null {
  if (typeof input['caretSpan'] !== 'function') return null
  const span: unknown = (input['caretSpan'] as () => unknown).call(input)
  return isRecord(span) && typeof span['end'] === 'number' ? span['end'] : null
}

async function tryClaimAndAppendArgs(
  ctx: ClientContext,
  actx: Record<string, unknown>,
  input: Record<string, unknown>,
  spelling: string,
  argsText: string,
): Promise<boolean> {
  const triggers = readOptionalService(ctx, 'inputTriggers')
  if (!isRecord(triggers) || typeof triggers['sessionOf'] !== 'function') return false
  let controller: unknown
  try {
    controller = (triggers['sessionOf'] as (scope: unknown) => unknown).call(triggers, actx)
  } catch {
    return false
  }
  if (!isRecord(controller) || typeof controller['resolveClaim'] !== 'function') return false
  let claim: unknown
  try {
    claim = await (
      controller['resolveClaim'] as (token: string, signal: AbortSignal) => Promise<unknown>
    ).call(controller, spelling, new AbortController().signal)
  } catch {
    return false
  }
  if (!isRecord(claim)) return false
  ;(input['setDraft'] as (value: string) => void).call(input, spelling)
  const rev1 = readDraftRev(input)
  if (rev1 === null) return false
  const span1 = { start: 0, end: spelling.length, draftRev: rev1 }
  let claimed = false
  if (typeof input['beginCommand'] === 'function') {
    claimed = (input['beginCommand'] as (c: unknown, s: unknown) => boolean).call(
      input,
      claim,
      span1,
    )
  } else if (typeof actx['bail'] === 'function') {
    claimed =
      (actx['bail'] as (subj: unknown, ev: string, req: unknown) => unknown).call(
        actx,
        actx,
        'slash/input-begin-command',
        { claim, span: span1 },
      ) === true
  }
  if (!claimed) return false
  const rev2 = readDraftRev(input)
  const caretEnd = readCaretEnd(input)
  if (rev2 === null || caretEnd === null) return false
  const span2 = { start: caretEnd, end: caretEnd, draftRev: rev2 }
  if (typeof input['insertText'] === 'function') {
    return (input['insertText'] as (t: string, s: unknown) => boolean).call(input, argsText, span2)
  }
  if (typeof actx['bail'] === 'function') {
    return (
      (actx['bail'] as (subj: unknown, ev: string, req: unknown) => unknown).call(
        actx,
        actx,
        'slash/input-insert-text',
        { text: argsText, span: span2 },
      ) === true
    )
  }
  return false
}

export async function setScopedCommandDraft(
  ctx: ClientContext,
  composerBridge: ComposerBridge,
  sessionId: string,
  commandName: string,
  argsText: string,
): Promise<void> {
  const spelling = `/${commandName}`
  const token = `${spelling} `
  const sessions = readOptionalService(ctx, 'sessions')
  if (isRecord(sessions) && typeof sessions['scope'] === 'function') {
    const actx: unknown = (sessions['scope'] as (id: string) => unknown).call(sessions, sessionId)
    if (isRecord(actx) && typeof actx['get'] === 'function') {
      const conversation: unknown = (actx['get'] as (key: string) => unknown).call(
        actx,
        'conversation',
      )
      if (
        isRecord(conversation) &&
        isRecord(conversation['input']) &&
        typeof conversation['input']['for'] === 'function'
      ) {
        const input: unknown = (conversation['input']['for'] as (scope: unknown) => unknown).call(
          conversation['input'],
          actx,
        )
        if (isRecord(input) && typeof input['setDraft'] === 'function') {
          const applied = await tryClaimAndAppendArgs(ctx, actx, input, spelling, argsText)
          if (!applied) {
            ;(input['setDraft'] as (value: string) => void).call(input, `${token}${argsText}`)
          }
          return
        }
      }
    }
  }
  composerBridge.setCommandDraft([sessionId], token, argsText)
}
