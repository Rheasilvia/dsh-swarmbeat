import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useRef, useState } from 'react'
import type { SwarmExecutorModelConfig, SwarmSessionExecutorSnapshot } from '@shared'
import {
  SwarmSettingsPopover,
  type SwarmExecutorSaveResult,
  type SwarmLocaleKey,
  type SwarmSettingsMutationOp,
} from '@client/ui'
import type { CombinedPlaygroundLocaleKey } from './locales.ts'
import {
  PLAYGROUND_SETTINGS_PRESETS,
  applyMockExecutorSave,
  applyMockSettingsMutation,
  createMockSettingsFormState,
  isPlaygroundSettingsPreset,
  reloadMockSettingsCatalog,
  type MockSettingsFormState,
} from './settings-mock.ts'
import css from './SwarmSettingsPreview.module.css'

export interface SwarmSettingsPreviewProps {
  readonly t: Translate<SwarmLocaleKey>
  readonly pt: Translate<CombinedPlaygroundLocaleKey>
}

function formatSnapshotSummary(state: MockSettingsFormState, overridesNoneLabel: string): string {
  const { snapshot } = state
  const revLabel = snapshot.revision !== undefined ? String(snapshot.revision) : '-'
  const overrideKeys = snapshot.user !== undefined ? Object.keys(snapshot.user) : []
  const overridesLabel = overrideKeys.length > 0 ? overrideKeys.join(',') : overridesNoneLabel
  if (snapshot.value === undefined) {
    return `${snapshot.status} · rev ${revLabel} · overrides=${overridesLabel}`
  }
  const v = snapshot.value
  const ex = state.executor.snapshot
  return [
    `${snapshot.status}${snapshot.writable ? '' : ' (read-only)'}`,
    `rev ${revLabel}`,
    `enabled=${String(v.enabled)}`,
    `maxLiveWorkers=${String(v.maxLiveWorkers)}`,
    `defaultWorkspaceMode=${v.defaultWorkspaceMode}`,
    `executor=${ex && ex.provider && ex.model ? `${ex.provider}/${ex.model}` : 'follow-root'}`,
    `effort=${ex?.effort || 'default'}`,
    `executorRev=${ex ? String(ex.rev) : '-'}`,
    `dataDir=${v.dataDir}`,
    `channels=${String(v.channels)}`,
    `variant=${v.variant}`,
    `overrides=${overridesLabel}`,
  ].join(' · ')
}

export function SwarmSettingsPreview({ t, pt }: SwarmSettingsPreviewProps) {
  const headingId = useId()
  const [open, setOpen] = useState(false)
  const [openSeq, setOpenSeq] = useState(0)
  const [formState, setFormState] = useState<MockSettingsFormState>(() =>
    createMockSettingsFormState('writable'),
  )

  const toggleButtonRef = useRef<HTMLButtonElement>(null)
  const presetSelectRef = useRef<HTMLSelectElement>(null)
  const formStateRef = useRef(formState)
  const ignoreNextToggleClickRef = useRef(false)
  const reopenOnPresetChangeRef = useRef(false)

  const commitFormState = (next: MockSettingsFormState): void => {
    formStateRef.current = next
    setFormState(next)
  }

  useEffect(() => {
    if (!open) return
    let clearTimer: number | undefined
    const scheduleClear = (): void => {
      if (clearTimer !== undefined) window.clearTimeout(clearTimer)
      clearTimer = window.setTimeout(() => {
        ignoreNextToggleClickRef.current = false
      }, 0)
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (toggleButtonRef.current?.contains(target) === true) {
        ignoreNextToggleClickRef.current = true
      }
      if (presetSelectRef.current?.contains(target) === true) {
        reopenOnPresetChangeRef.current = true
      }
    }
    const onPointerEnd = (): void => {
      if (ignoreNextToggleClickRef.current) {
        scheduleClear()
      }
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerEnd, true)
    window.addEventListener('pointercancel', onPointerEnd, true)
    return () => {
      if (clearTimer !== undefined) window.clearTimeout(clearTimer)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerEnd, true)
      window.removeEventListener('pointercancel', onPointerEnd, true)
    }
  }, [open])

  const handleToggle = (): void => {
    if (ignoreNextToggleClickRef.current) {
      ignoreNextToggleClickRef.current = false
      return
    }
    if (open) {
      setOpen(false)
      return
    }
    setOpenSeq((seq) => seq + 1)
    setOpen(true)
  }

  const handleSave = async (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision: number | undefined,
  ): Promise<boolean> => {
    const result = applyMockSettingsMutation(formStateRef.current, ops, expectedRevision)
    commitFormState(result.nextState)
    return result.accepted
  }

  const handleSaveExecutor = async (
    choice: SwarmExecutorModelConfig,
    expected: Pick<SwarmSessionExecutorSnapshot, 'createdAt' | 'rev'>,
  ): Promise<SwarmExecutorSaveResult> => {
    const saved = applyMockExecutorSave(formStateRef.current, choice, expected)
    commitFormState(saved.nextState)
    return saved.result
  }

  return (
    <section className={css['section']} aria-labelledby={headingId}>
      <div className={css['headerRow']}>
        <h3 id={headingId} className={css['heading']}>
          {pt('playground.settingsHeading')}
        </h3>
        <span className={css['hint']}>{pt('playground.settingsComposerHint')}</span>
      </div>

      <div className={css['composerCard']} data-composer-card="">
        <div className={css['overlayAnchor']} data-composer-overlay="">
          <SwarmSettingsPopover
            key={formState.preset}
            open={open}
            openSeq={openSeq}
            form={formState.snapshot}
            catalog={formState.catalog}
            executor={formState.executor}
            t={t}
            onReloadCatalog={() => commitFormState(reloadMockSettingsCatalog(formStateRef.current))}
            onSaveExecutor={handleSaveExecutor}
            onSave={handleSave}
            onClose={() => setOpen(false)}
          />
        </div>
        <div className={css['composerRow']}>
          <code className={css['commandToken']}>/swarmit settings</code>
          <button
            ref={toggleButtonRef}
            type="button"
            className={css['toggleButton']}
            aria-expanded={open}
            onClick={handleToggle}
          >
            {open ? pt('playground.settingsClose') : pt('playground.settingsOpen')}
          </button>
        </div>
      </div>

      <div className={css['controlsRow']}>
        <select
          ref={presetSelectRef}
          aria-label={pt('playground.settingsPreset')}
          className={css['presetSelect']}
          value={formState.preset}
          onBlur={() => {
            reopenOnPresetChangeRef.current = false
          }}
          onChange={(event) => {
            const nextPreset = event.currentTarget.value
            if (!isPlaygroundSettingsPreset(nextPreset)) return
            const shouldReopen = reopenOnPresetChangeRef.current
            reopenOnPresetChangeRef.current = false
            commitFormState(createMockSettingsFormState(nextPreset))
            if (shouldReopen) {
              setOpenSeq((seq) => seq + 1)
              setOpen(true)
            }
          }}
        >
          {PLAYGROUND_SETTINGS_PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {pt(`playground.settingsPreset.${preset}`)}
            </option>
          ))}
        </select>
      </div>

      <output className={css['snapshotSummary']} data-testid="playground-settings-snapshot">
        {formatSnapshotSummary(formState, pt('playground.settingsOverridesNone'))}
      </output>
    </section>
  )
}
