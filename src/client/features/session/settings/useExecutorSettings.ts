import { useEffect, useRef, useState } from 'react'
import type { SwarmExecutorModelConfig, SwarmSessionExecutorSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  collectFollowRootEfforts,
  encodeExecutorModelKey,
  type SwarmExecutorSaveResult,
  type SwarmSessionExecutorState,
  type SwarmSettingsCatalogState,
} from './executor-catalog.ts'

const SAVE_NOTICE: Readonly<Record<SwarmExecutorSaveResult, SwarmLocaleKey>> = {
  saved: 'settings.executor.saved',
  stale: 'settings.executor.stale',
  invalid: 'settings.executor.invalid',
  failed: 'settings.error.saveFailed',
}

export function useExecutorSettings(
  executor: SwarmSessionExecutorState,
  catalog: SwarmSettingsCatalogState,
  onSaveExecutor?: (
    choice: SwarmExecutorModelConfig,
    expected: Pick<SwarmSessionExecutorSnapshot, 'createdAt' | 'rev'>,
  ) => Promise<SwarmExecutorSaveResult>,
) {
  const [draft, setDraft] = useState<SwarmExecutorModelConfig | null>(null)
  const [notice, setNotice] = useState<SwarmLocaleKey | null>(null)
  const mountedRef = useRef(true)
  const savingRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const saved = executor.snapshot
  const choice: SwarmExecutorModelConfig = draft ?? {
    provider: saved?.provider ?? '',
    model: saved?.model ?? '',
    effort: saved?.effort ?? '',
  }
  const key = encodeExecutorModelKey(choice.provider, choice.model)
  const lookup = (id: string) =>
    catalog.models.find((m) => encodeExecutorModelKey(m.provider, m.id) === id)
  const current = key ? lookup(key) : undefined
  const metaUnavailable = current?.metadata_status === 'unavailable'
  const efforts = !key
    ? collectFollowRootEfforts(catalog.models)
    : current?.metadata_status === 'ready'
      ? current.efforts
      : []
  const missingEffort = Boolean(choice.effort) && !efforts.some((o) => o.id === choice.effort)
  const dirty =
    saved !== undefined &&
    draft !== null &&
    (draft.provider !== saved.provider ||
      draft.model !== saved.model ||
      draft.effort !== saved.effort)
  const controlsDisabled =
    executor.saving || executor.status !== 'ready' || !saved || !onSaveExecutor
  const canSave = !controlsDisabled && dirty && Boolean(choice.provider) === Boolean(choice.model)

  const changeModel = (rawKey: string): void => {
    const next = rawKey ? lookup(rawKey) : undefined
    if (rawKey && !next) return
    const cleared =
      next?.metadata_status === 'ready' &&
      Boolean(choice.effort) &&
      !next.efforts.some((o) => o.id === choice.effort)
    setDraft({
      provider: next?.provider ?? '',
      model: next?.id ?? '',
      effort: cleared ? '' : choice.effort,
    })
    setNotice(cleared ? 'settings.executor.effortCleared' : null)
  }

  const changeEffort = (effort: string): void => {
    setNotice(null)
    setDraft({ ...choice, effort })
  }

  const save = async (): Promise<void> => {
    if (savingRef.current || !canSave || !saved || !onSaveExecutor) return
    savingRef.current = true
    setNotice(null)
    try {
      const result = await onSaveExecutor(choice, { createdAt: saved.createdAt, rev: saved.rev })
      if (!mountedRef.current) return
      if (result === 'saved') setDraft(null)
      setNotice(SAVE_NOTICE[result])
    } catch {
      if (mountedRef.current) setNotice('settings.error.saveFailed')
    } finally {
      savingRef.current = false
    }
  }

  return {
    choice,
    key,
    current,
    efforts,
    metaUnavailable,
    missingEffort,
    dirty,
    controlsDisabled,
    canSave,
    saving: executor.saving,
    notice,
    changeModel,
    changeEffort,
    save,
  }
}
