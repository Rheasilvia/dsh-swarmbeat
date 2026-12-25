import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import {
  encodeExecutorModelKey,
  formatExecutorModelLabel,
  type SwarmSessionExecutorState,
  type SwarmSettingsCatalogState,
} from './executor-catalog.ts'
import css from './SwarmSettingsFields.module.css'
import type { useExecutorSettings } from './useExecutorSettings.ts'

export interface ExecutorModelFieldsProps {
  readonly instanceId: string
  readonly executor: SwarmSessionExecutorState
  readonly catalog: SwarmSettingsCatalogState
  readonly state: ReturnType<typeof useExecutorSettings>
  readonly t: Translate<SwarmLocaleKey>
  readonly onRetry?: (() => void) | undefined
}

export function ExecutorModelFields({
  instanceId,
  executor,
  catalog,
  state,
  t,
  onRetry,
}: ExecutorModelFieldsProps) {
  const modelId = `${instanceId}-executor-model`
  const effortId = `${instanceId}-executor-effort`
  const { choice, key, current, efforts, metaUnavailable, missingEffort, notice } = state
  const hasSnapshot = executor.snapshot !== undefined
  const savedModelDisplay = `${choice.provider}/${choice.model}`
  const hasSavedUnlisted = hasSnapshot && Boolean(key) && !current
  const btnCls = cx(primitives['focusRingTight'], css['switch'])
  const selCls = cx(primitives['mono'], primitives['focusRingTight'], css['input'])
  const blockCls = cx(primitives['col'], primitives['minW0'], css['fieldBlock'])
  const showRetry =
    Boolean(onRetry) &&
    (catalog.status === 'error' ||
      catalog.unavailableProviders.length > 0 ||
      metaUnavailable ||
      executor.status === 'error')
  const isErrorNotice =
    notice !== null &&
    notice !== 'settings.executor.saved' &&
    notice !== 'settings.executor.effortCleared'

  return (
    <section className={cx(primitives['col'], css['section'])} aria-labelledby={`${modelId}-label`}>
      <div className={blockCls}>
        <div className={cx(primitives['rowWrap'], css['sectionHeader'])}>
          <label id={`${modelId}-label`} htmlFor={modelId} className={css['fieldLabel']}>
            {t('settings.field.executorModel.label')}
          </label>
          {showRetry ? (
            <button type="button" className={btnCls} onClick={onRetry}>
              {t('settings.executor.retry')}
            </button>
          ) : null}
          <button
            type="button"
            className={btnCls}
            disabled={!state.canSave}
            onClick={() => void state.save()}
          >
            {t(state.saving ? 'settings.action.saving' : 'settings.executor.save')}
          </button>
        </div>
        <select
          id={modelId}
          value={key}
          disabled={state.controlsDisabled}
          aria-describedby={`${modelId}-hint ${modelId}-status`}
          className={selCls}
          onChange={(e) => state.changeModel(e.currentTarget.value)}
        >
          <option value="">{t('settings.option.executor.inheritCaller')}</option>
          {hasSavedUnlisted ? <option value={key}>{savedModelDisplay}</option> : null}
          {catalog.models.map((entry) => {
            const k = encodeExecutorModelKey(entry.provider, entry.id)
            return (
              <option key={k} value={k}>
                {formatExecutorModelLabel(entry)}
              </option>
            )
          })}
        </select>
        <span id={`${modelId}-hint`} className={css['fieldHint']}>
          {t('settings.field.executorModel.hint')}
        </span>
        <div id={`${modelId}-status`} className={primitives['col']}>
          {!hasSnapshot && executor.status === 'loading' && catalog.status !== 'loading' ? (
            <span className={css['fieldHint']}>{t('settings.executor.loading')}</span>
          ) : null}
          {!hasSnapshot && executor.status === 'error' ? (
            <span className={css['fieldError']}>{t('settings.executor.loadFailed')}</span>
          ) : null}
          {notice === 'settings.executor.saved' ? (
            <output className={css['fieldHint']}>{t(notice)}</output>
          ) : null}
          {isErrorNotice ? (
            <span className={css['fieldError']} role="alert">
              {t(notice)}
            </span>
          ) : null}
          {catalog.status === 'loading' ? (
            <span className={css['fieldHint']}>{t('settings.executor.loading')}</span>
          ) : null}
          {catalog.status === 'error' ? (
            <span className={css['fieldError']}>{t('settings.executor.error')}</span>
          ) : null}
          {catalog.status === 'ready' && !catalog.models.length ? (
            <span className={css['fieldHint']}>{t('settings.executor.empty')}</span>
          ) : null}
          {catalog.unavailableProviders.length > 0 ? (
            <span className={css['fieldHint']}>
              {t('settings.executor.partial', {
                providers: catalog.unavailableProviders.join(', '),
              })}
            </span>
          ) : null}
          {hasSavedUnlisted && catalog.status === 'ready' ? (
            <span className={css['fieldError']}>
              {t('settings.executor.savedModelMissing', { model: savedModelDisplay })}
            </span>
          ) : null}
        </div>
      </div>

      <div className={blockCls}>
        <label htmlFor={effortId} className={css['fieldLabel']}>
          {t('settings.field.executorEffort.label')}
        </label>
        <select
          id={effortId}
          value={choice.effort}
          disabled={state.controlsDisabled}
          aria-describedby={`${effortId}-hint ${effortId}-status`}
          className={selCls}
          onChange={(e) => state.changeEffort(e.currentTarget.value)}
        >
          <option value="">
            {t(
              key
                ? 'settings.option.executor.modelDefault'
                : 'settings.option.executor.inheritEffort',
            )}
          </option>
          {missingEffort ? <option value={choice.effort}>{choice.effort}</option> : null}
          {efforts.map((opt) => (
            <option key={opt.id} value={opt.id}>
              {opt.name}
            </option>
          ))}
        </select>
        <span id={`${effortId}-hint`} className={css['fieldHint']}>
          {t('settings.field.executorEffort.hint')}
        </span>
        <div id={`${effortId}-status`} className={primitives['col']}>
          {notice === 'settings.executor.effortCleared' ? (
            <span className={css['fieldHint']}>{t(notice)}</span>
          ) : null}
          {metaUnavailable ? (
            <span className={css['fieldHint']}>{t('settings.executor.metaUnavailable')}</span>
          ) : null}
          {current && !metaUnavailable && !efforts.length ? (
            <span className={css['fieldHint']}>{t('settings.executor.noEfforts')}</span>
          ) : null}
          {hasSnapshot &&
          missingEffort &&
          !metaUnavailable &&
          (!key || current) &&
          catalog.status === 'ready' ? (
            <span className={css['fieldError']}>
              {t('settings.executor.savedEffortMissing', { effort: choice.effort })}
            </span>
          ) : null}
        </div>
      </div>
    </section>
  )
}
