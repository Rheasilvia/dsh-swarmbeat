import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import {
  decodeExecutorModelKey,
  encodeExecutorModelKey,
  formatExecutorModelLabel,
  isSavedExecutorModelMissing,
  resolveExecutorEffortChoices,
  type SwarmSettingsCatalogState,
} from './executor-catalog.ts'
import css from './SwarmSettingsFields.module.css'
import type { SwarmSettingsDraft, SwarmSettingsValidationErrors } from './settings-draft.ts'

export interface ExecutorModelFieldsProps {
  readonly instanceId: string
  readonly draft: SwarmSettingsDraft
  readonly validation: SwarmSettingsValidationErrors
  readonly catalog: SwarmSettingsCatalogState
  readonly effortClearedNotice: boolean
  readonly disabled: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly onReloadCatalog?: () => void
  readonly onModelChange: (provider: string, model: string) => void
  readonly onEffortChange: (effort: string) => void
}

export function ExecutorModelFields({
  instanceId,
  draft,
  validation,
  catalog,
  effortClearedNotice,
  disabled,
  t,
  onReloadCatalog,
  onModelChange,
  onEffortChange,
}: ExecutorModelFieldsProps) {
  const modelId = `${instanceId}-executor-model`
  const modelHintId = `${instanceId}-executor-model-hint`
  const modelStatusId = `${instanceId}-executor-model-status`
  const effortId = `${instanceId}-executor-effort`
  const effortHintId = `${instanceId}-executor-effort-hint`
  const effortStatusId = `${instanceId}-executor-effort-status`

  const isInherit = draft.executorProvider.length === 0 && draft.executorModel.length === 0
  const selectedKey = encodeExecutorModelKey(draft.executorProvider, draft.executorModel)
  const savedModelMissing = isSavedExecutorModelMissing(
    draft.executorProvider,
    draft.executorModel,
    catalog,
  )
  const effortInfo = resolveExecutorEffortChoices(
    draft.executorProvider,
    draft.executorModel,
    draft.executorEffort,
    catalog,
  )
  const savedModelDisplay = `${draft.executorProvider}/${draft.executorModel}`
  const hasSavedUnlisted =
    !isInherit &&
    !catalog.models.some(
      (entry) => entry.provider === draft.executorProvider && entry.id === draft.executorModel,
    )

  return (
    <>
      <div className={cx(primitives['col'], primitives['minW0'], css['fieldBlock'])}>
        <div className={cx(primitives['rowWrap'], css['sectionHeader'])}>
          <label htmlFor={modelId} className={css['fieldLabel']}>
            {t('settings.field.executorModel.label')}
          </label>
          {(catalog.status === 'error' ||
            catalog.unavailableProviders.length > 0 ||
            effortInfo.mode === 'unavailable-metadata') &&
          onReloadCatalog ? (
            <button
              type="button"
              className={cx(primitives['focusRingTight'], css['switch'])}
              onClick={onReloadCatalog}
            >
              {t('settings.executor.retry')}
            </button>
          ) : null}
        </div>
        <select
          id={modelId}
          value={selectedKey}
          disabled={disabled}
          aria-invalid={validation.executorPair}
          aria-describedby={`${modelHintId} ${modelStatusId}`}
          className={cx(primitives['mono'], primitives['focusRingTight'], css['input'])}
          onChange={(event) => {
            const decoded = decodeExecutorModelKey(event.currentTarget.value)
            if (decoded) onModelChange(decoded.provider, decoded.model)
          }}
        >
          <option value="">{t('settings.option.executor.inheritCaller')}</option>
          {hasSavedUnlisted ? <option value={selectedKey}>{savedModelDisplay}</option> : null}
          {catalog.models.map((entry) => {
            const key = encodeExecutorModelKey(entry.provider, entry.id)
            return (
              <option key={key} value={key}>
                {formatExecutorModelLabel(entry, catalog.models)}
              </option>
            )
          })}
        </select>
        <span id={modelHintId} className={css['fieldHint']}>
          {t('settings.field.executorModel.hint')}
        </span>
        <div id={modelStatusId} className={primitives['col']}>
          {validation.executorPair ? (
            <span className={css['fieldError']}>{t('settings.error.executorPair')}</span>
          ) : null}
          {catalog.status === 'loading' ? (
            <span className={css['fieldHint']}>{t('settings.executor.loading')}</span>
          ) : null}
          {catalog.status === 'error' ? (
            <span className={css['fieldError']}>{t('settings.executor.error')}</span>
          ) : null}
          {catalog.status === 'ready' && catalog.models.length === 0 ? (
            <span className={css['fieldHint']}>{t('settings.executor.empty')}</span>
          ) : null}
          {catalog.unavailableProviders.length > 0 ? (
            <span className={css['fieldHint']}>
              {t('settings.executor.partial', {
                providers: catalog.unavailableProviders.join(', '),
              })}
            </span>
          ) : null}
          {savedModelMissing ? (
            <span className={css['fieldError']}>
              {t('settings.executor.savedModelMissing', { model: savedModelDisplay })}
            </span>
          ) : null}
        </div>
      </div>

      <div className={cx(primitives['col'], primitives['minW0'], css['fieldBlock'])}>
        <label htmlFor={effortId} className={css['fieldLabel']}>
          {t('settings.field.executorEffort.label')}
        </label>
        <select
          id={effortId}
          value={draft.executorEffort}
          disabled={disabled}
          aria-describedby={`${effortHintId} ${effortStatusId}`}
          className={cx(primitives['mono'], primitives['focusRingTight'], css['input'])}
          onChange={(event) => onEffortChange(event.currentTarget.value)}
        >
          <option value="">
            {isInherit
              ? t('settings.option.executor.inheritEffort')
              : t('settings.option.executor.modelDefault')}
          </option>
          {draft.executorEffort.length > 0 &&
          !effortInfo.options.some((opt) => opt.id === draft.executorEffort) ? (
            <option value={draft.executorEffort}>{draft.executorEffort}</option>
          ) : null}
          {effortInfo.options.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.name}
            </option>
          ))}
        </select>
        <span id={effortHintId} className={css['fieldHint']}>
          {t('settings.field.executorEffort.hint')}
        </span>
        <div id={effortStatusId} className={primitives['col']}>
          {effortClearedNotice ? (
            <span className={css['fieldHint']}>{t('settings.executor.effortCleared')}</span>
          ) : null}
          {effortInfo.mode === 'unavailable-metadata' ? (
            <span className={css['fieldHint']}>{t('settings.executor.metaUnavailable')}</span>
          ) : null}
          {effortInfo.mode === 'empty' ? (
            <span className={css['fieldHint']}>{t('settings.executor.noEfforts')}</span>
          ) : null}
          {effortInfo.savedEffortMissing ? (
            <span className={css['fieldError']}>
              {t('settings.executor.savedEffortMissing', { effort: draft.executorEffort })}
            </span>
          ) : null}
        </div>
      </div>
    </>
  )
}
