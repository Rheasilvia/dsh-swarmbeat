import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { StageArtifactView } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'

export interface StageArtifactCitation {
  readonly initialDraft: string
  readonly appendToken: string
  readonly target: string
}

export interface ComposerReferenceTarget {
  readonly insertReference: (citation: StageArtifactCitation) => void
}

export interface ComposerBridge {
  readonly register: (key: string, target: ComposerReferenceTarget) => () => void
  readonly insertReference: (keys: readonly string[], citation: StageArtifactCitation) => boolean
}

export function buildStageArtifactCitation(
  artifact: Pick<StageArtifactView, 'target' | 'member' | 'revision'>,
  t: Translate<SwarmLocaleKey>,
): StageArtifactCitation {
  const context =
    artifact.revision > 1
      ? `v${String(artifact.revision)}, @${artifact.member}`
      : `@${artifact.member}`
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

const TARGET_TOKEN_CHAR = /[A-Za-z0-9_./\\:-]/u

export function hasStageArtifactCitation(draft: string, citation: StageArtifactCitation): boolean {
  if (draft.includes(citation.appendToken)) return true
  const target = citation.target
  if (target.length === 0) return false
  let index = draft.indexOf(target)
  while (index >= 0) {
    const before = index > 0 ? draft.charAt(index - 1) : ''
    const afterIndex = index + target.length
    const after = afterIndex < draft.length ? draft.charAt(afterIndex) : ''
    if (!TARGET_TOKEN_CHAR.test(before) && !TARGET_TOKEN_CHAR.test(after)) {
      return true
    }
    index = draft.indexOf(target, index + 1)
  }
  return false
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
  }
}
