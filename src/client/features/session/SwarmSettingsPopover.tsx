import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useRef } from 'react'
import type { SwarmExecutorModelConfig, SwarmSessionExecutorSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import {
  IDLE_SWARM_SESSION_EXECUTOR,
  IDLE_SWARM_SETTINGS_CATALOG,
  type SwarmExecutorSaveResult,
  type SwarmSessionExecutorState,
  type SwarmSettingsCatalogState,
} from './executor-catalog.ts'
import { ExecutorModelFields } from './ExecutorModelFields.tsx'
import { SwarmSettingsFields } from './SwarmSettingsFields.tsx'
import css from './SwarmSettingsPopover.module.css'
import type { SwarmSettingsFormSnapshot, SwarmSettingsMutationOp } from './settings-draft.ts'
import { useExecutorSettings } from './useExecutorSettings.ts'
import { usePopoverMaxHeight } from './usePopoverMaxHeight.ts'
import { useSettingsPopover } from './useSettingsPopover.ts'

export interface SwarmSettingsPopoverProps {
  readonly open: boolean
  readonly openSeq?: number
  readonly form: SwarmSettingsFormSnapshot
  readonly catalog?: SwarmSettingsCatalogState
  readonly executor?: SwarmSessionExecutorState
  readonly t: Translate<SwarmLocaleKey>
  readonly onReloadCatalog?: () => void
  readonly onReloadExecutor?: () => void
  readonly onSaveExecutor?: (
    choice: SwarmExecutorModelConfig,
    expected: Pick<SwarmSessionExecutorSnapshot, 'createdAt' | 'rev'>,
  ) => Promise<SwarmExecutorSaveResult>
  readonly onSave: (
    ops: readonly SwarmSettingsMutationOp[],
    expectedRevision: number | undefined,
  ) => Promise<boolean>
  readonly onClose: () => void
}

function SwarmSettingsPopoverDialog({
  openSeq = 1,
  form,
  catalog = IDLE_SWARM_SETTINGS_CATALOG,
  executor = IDLE_SWARM_SESSION_EXECUTOR,
  t,
  onReloadCatalog,
  onReloadExecutor,
  onSaveExecutor,
  onSave,
  onClose,
}: Omit<SwarmSettingsPopoverProps, 'open'>) {
  const instanceId = useId()
  const headingId = `${instanceId}-heading`

  const dialogRef = useRef<HTMLDialogElement>(null)
  const initialControlRef = useRef<HTMLButtonElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const saveButtonRef = useRef<HTMLButtonElement>(null)

  const executorSettings = useExecutorSettings(executor, catalog, onSaveExecutor)

  const {
    draft,
    validation,
    fieldsDisabled,
    saving,
    saveNotice,
    canReset,
    canSave,
    handleFieldChange,
    handleReset,
    handleSave,
    handleKeyDown,
    dismissWithFocusRestore,
  } = useSettingsPopover({
    openSeq,
    form,
    keepOpen: executorSettings.dirty,
    dialogRef,
    initialControlRef,
    cancelButtonRef,
    saveButtonRef,
    onSave,
    onClose,
  })

  const maxHeight = usePopoverMaxHeight(dialogRef, `${String(openSeq)}:${form.status}`)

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
      className={cx(tokensCss['swarmTokens'], primitives['col'], css['popover'])}
      style={maxHeight !== undefined ? { maxHeight } : undefined}
      onKeyDown={handleKeyDown}
    >
      <div className={cx(primitives['col'], primitives['shrink0'], css['header'])}>
        <h2 id={headingId} className={css['title']}>
          {t('settings.title')}
        </h2>
        <p className={css['subtitle']}>{t('settings.subtitle')}</p>
      </div>

      <div className={cx(primitives['col'], css['body'])}>
        {statusText !== null ? <output className={css['statusBanner']}>{statusText}</output> : null}

        {saveNotice !== null ? (
          <div className={css['errorBanner']} role="alert">
            {saveNotice === 'refused'
              ? t('settings.error.saveRefused')
              : t('settings.error.saveFailed')}
          </div>
        ) : null}

        <ExecutorModelFields
          instanceId={instanceId}
          executor={executor}
          catalog={catalog}
          state={executorSettings}
          t={t}
          onRetry={
            onReloadCatalog || onReloadExecutor
              ? () => {
                  if (executor.status === 'error') onReloadExecutor?.()
                  onReloadCatalog?.()
                }
              : undefined
          }
        />

        <SwarmSettingsFields
          instanceId={instanceId}
          draft={draft}
          validation={validation}
          disabled={fieldsDisabled}
          t={t}
          initialControlRef={initialControlRef}
          onChange={handleFieldChange}
        />
      </div>

      <div className={cx(primitives['row'], primitives['shrink0'], css['footer'])}>
        <button
          type="button"
          className={cx(primitives['focusRing'], css['resetButton'])}
          disabled={!canReset}
          onClick={handleReset}
        >
          {t('settings.action.reset')}
        </button>
        <div className={cx(primitives['row'], css['footerActions'])}>
          <button
            ref={cancelButtonRef}
            type="button"
            className={cx(primitives['focusRing'], css['cancelButton'])}
            onClick={dismissWithFocusRestore}
          >
            {t('settings.action.cancel')}
          </button>
          <button
            ref={saveButtonRef}
            type="button"
            className={cx(primitives['focusRing'], css['saveButton'])}
            disabled={!canSave}
            onClick={() => {
              void handleSave()
            }}
          >
            {saving ? t('settings.action.saving') : t('settings.action.save')}
          </button>
        </div>
      </div>
    </dialog>
  )
}

export function SwarmSettingsPopover({ open, ...rest }: SwarmSettingsPopoverProps) {
  if (!open) return null
  return <SwarmSettingsPopoverDialog {...rest} />
}
