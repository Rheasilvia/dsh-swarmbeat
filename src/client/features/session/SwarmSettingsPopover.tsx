import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import tokensCss from '@client/components/tokens.module.css'
import { SwarmSettingsFields } from './SwarmSettingsFields.tsx'
import css from './SwarmSettingsPopover.module.css'
import {
  buildSettingsMutationOps,
  createDraftFromValues,
  validateSettingsDraft,
  type SwarmSettingsDraft,
  type SwarmSettingsFormSnapshot,
  type SwarmSettingsMutationOp,
} from './settings-draft.ts'
import { usePopoverFocusDismiss } from './usePopoverFocusDismiss.ts'

export interface SwarmSettingsPopoverProps {
  readonly open: boolean
  readonly openSeq?: number
  readonly form: SwarmSettingsFormSnapshot
  readonly t: Translate<SwarmLocaleKey>
  readonly onSave: (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision: number | undefined,
  ) => Promise<boolean>
  readonly onClose: () => void
}

type SaveNoticeKind = 'refused' | 'failed' | null

interface DirtyDraftState {
  readonly draft: SwarmSettingsDraft
  readonly baselineRevision: number | undefined
}

function SwarmSettingsPopoverDialog({
  openSeq = 1,
  form,
  t,
  onSave,
  onClose,
}: Omit<SwarmSettingsPopoverProps, 'open'>) {
  const instanceId = useId()
  const headingId = `${instanceId}-heading`

  const [dirtyState, setDirtyState] = useState<DirtyDraftState | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveNotice, setSaveNotice] = useState<SaveNoticeKind>(null)

  const dialogRef = useRef<HTMLDialogElement>(null)
  const initialControlRef = useRef<HTMLButtonElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const savingRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const { dismissWithFocusRestore } = usePopoverFocusDismiss({
    openSeq,
    dialogRef,
    initialControlRef,
    fallbackControlRef: cancelButtonRef,
    onClose,
  })

  const draft = dirtyState?.draft ?? createDraftFromValues(form.value)
  const expectedRevision = dirtyState !== null ? dirtyState.baselineRevision : form.revision
  const validation = validateSettingsDraft(draft)
  const pendingOps = buildSettingsMutationOps(draft, form)
  const fieldsDisabled = saving || form.status !== 'ready' || !form.writable
  const canSave = !fieldsDisabled && validation.valid && pendingOps.length > 0

  const updateDraft = <K extends keyof SwarmSettingsDraft>(
    key: K,
    value: SwarmSettingsDraft[K],
  ): void => {
    setSaveNotice(null)
    setDirtyState((prev) => {
      const baseDraft = prev?.draft ?? createDraftFromValues(form.value)
      const baselineRevision = prev !== null ? prev.baselineRevision : form.revision
      return {
        draft: { ...baseDraft, [key]: value },
        baselineRevision,
      }
    })
  }

  const handleSave = async (): Promise<void> => {
    if (savingRef.current || !canSave) return
    savingRef.current = true
    setSaving(true)
    setSaveNotice(null)
    try {
      const accepted = await onSave(pendingOps, expectedRevision)
      if (!mountedRef.current) return
      savingRef.current = false
      setSaving(false)
      if (accepted) {
        dismissWithFocusRestore()
        return
      }
      setDirtyState(null)
      setSaveNotice('refused')
    } catch {
      if (!mountedRef.current) return
      savingRef.current = false
      setSaving(false)
      setSaveNotice('failed')
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    dismissWithFocusRestore()
  }

  const statusText =
    form.status === 'loading'
      ? t('settings.status.loading')
      : form.status === 'unavailable'
        ? t('settings.status.unavailable')
        : !form.writable
          ? t('settings.status.readOnly')
          : null

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="false"
      aria-labelledby={headingId}
      tabIndex={-1}
      data-testid="swarm-settings-popover"
      className={`${tokensCss['swarmTokens']} ${css['popover']}`}
      onKeyDown={handleKeyDown}
    >
      <div className={css['header']}>
        <h2 id={headingId} className={css['title']}>
          {t('settings.title')}
        </h2>
        <p className={css['subtitle']}>{t('settings.subtitle')}</p>
      </div>

      <div className={css['body']}>
        {statusText !== null ? <output className={css['statusBanner']}>{statusText}</output> : null}

        {saveNotice !== null ? (
          <div className={css['errorBanner']} role="alert">
            {saveNotice === 'refused'
              ? t('settings.error.saveRefused')
              : t('settings.error.saveFailed')}
          </div>
        ) : null}

        <SwarmSettingsFields
          instanceId={instanceId}
          draft={draft}
          validation={validation}
          disabled={fieldsDisabled}
          t={t}
          initialControlRef={initialControlRef}
          onChange={updateDraft}
        />
      </div>

      <div className={css['footer']}>
        <button
          ref={cancelButtonRef}
          type="button"
          className={css['cancelButton']}
          onClick={dismissWithFocusRestore}
        >
          {t('settings.action.cancel')}
        </button>
        <button
          type="button"
          className={css['saveButton']}
          disabled={!canSave}
          onClick={() => {
            void handleSave()
          }}
        >
          {saving ? t('settings.action.saving') : t('settings.action.save')}
        </button>
      </div>
    </dialog>
  )
}

export function SwarmSettingsPopover({ open, ...rest }: SwarmSettingsPopoverProps) {
  if (!open) return null
  return <SwarmSettingsPopoverDialog {...rest} />
}
