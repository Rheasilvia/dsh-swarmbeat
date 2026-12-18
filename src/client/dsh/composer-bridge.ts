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
