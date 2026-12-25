import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Ref } from 'react'
import {
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
  SWARM_PROMPT_VARIANTS,
  SWARM_WORKSPACE_MODES,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { ExecutorModelFields } from './ExecutorModelFields.tsx'
import { IDLE_SWARM_SETTINGS_CATALOG, type SwarmSettingsCatalogState } from './executor-catalog.ts'
import { SettingsSegmentedField, SettingsSwitchRow } from './SwarmSettingsControls.tsx'
import css from './SwarmSettingsFields.module.css'
import type { SwarmSettingsDraft, SwarmSettingsValidationErrors } from './settings-draft.ts'

const WORKSPACE_OPTION_KEYS = {
  inherit: 'settings.option.workspace.inherit',
  share: 'settings.option.workspace.share',
  branch: 'settings.option.workspace.branch',
} as const satisfies Record<(typeof SWARM_WORKSPACE_MODES)[number], SwarmLocaleKey>

const VARIANT_OPTION_KEYS = {
  base: 'settings.option.variant.base',
  coordination: 'settings.option.variant.coordination',
  sizing: 'settings.option.variant.sizing',
} as const satisfies Record<(typeof SWARM_PROMPT_VARIANTS)[number], SwarmLocaleKey>

export interface SwarmSettingsFieldsProps {
  readonly instanceId: string
  readonly draft: SwarmSettingsDraft
  readonly validation: SwarmSettingsValidationErrors
  readonly catalog?: SwarmSettingsCatalogState
  readonly effortClearedNotice?: boolean
  readonly disabled: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly initialControlRef: Ref<HTMLButtonElement>
  readonly onReloadCatalog?: () => void
  readonly onExecutorModelChange: (provider: string, model: string) => void
  readonly onChange: <K extends keyof SwarmSettingsDraft>(
    key: K,
    value: SwarmSettingsDraft[K],
  ) => void
}

export function SwarmSettingsFields({
  instanceId,
  draft,
  validation,
  catalog = IDLE_SWARM_SETTINGS_CATALOG,
  effortClearedNotice = false,
  disabled,
  t,
  initialControlRef,
  onReloadCatalog,
  onExecutorModelChange,
  onChange,
}: SwarmSettingsFieldsProps) {
  const liveGroupId = `${instanceId}-live-group`
  const activationGroupId = `${instanceId}-activation-group`
  const enabledLabelId = `${instanceId}-enabled-label`
  const enabledHintId = `${instanceId}-enabled-hint`
  const maxWorkersInputId = `${instanceId}-max-workers`
  const maxWorkersHintId = `${instanceId}-max-workers-hint`
  const maxWorkersErrorId = `${instanceId}-max-workers-error`
  const workspaceLabelId = `${instanceId}-workspace-label`
  const workspaceHintId = `${instanceId}-workspace-hint`
  const dataDirInputId = `${instanceId}-data-dir`
  const dataDirHintId = `${instanceId}-data-dir-hint`
  const dataDirErrorId = `${instanceId}-data-dir-error`
  const channelsLabelId = `${instanceId}-channels-label`
  const channelsHintId = `${instanceId}-channels-hint`
  const variantLabelId = `${instanceId}-variant-label`
  const variantHintId = `${instanceId}-variant-hint`

  return (
    <>
      <section className={cx(primitives['col'], css['section'])} aria-labelledby={liveGroupId}>
        <div className={cx(primitives['rowWrap'], css['sectionHeader'])}>
          <span
            id={liveGroupId}
            className={cx(primitives['pill'], primitives['shrink0'], css['tierBadge'])}
            data-tier="live"
          >
            {t('settings.tier.live')}
          </span>
          <span className={css['tierHint']}>{t('settings.tier.liveHint')}</span>
        </div>

        <SettingsSwitchRow
          buttonRef={initialControlRef}
          labelId={enabledLabelId}
          hintId={enabledHintId}
          label={t('settings.field.enabled.label')}
          hint={t('settings.field.enabled.hint')}
          checked={draft.enabled}
          disabled={disabled}
          onLabel={t('settings.state.on')}
          offLabel={t('settings.state.off')}
          onToggle={() => onChange('enabled', !draft.enabled)}
        />

        <div className={cx(primitives['col'], primitives['minW0'], css['fieldBlock'])}>
          <label htmlFor={maxWorkersInputId} className={css['fieldLabel']}>
            {t('settings.field.maxLiveWorkers.label')}
          </label>
          <input
            id={maxWorkersInputId}
            type="number"
            inputMode="numeric"
            min={SWARM_MAX_LIVE_WORKERS_MIN}
            max={SWARM_MAX_LIVE_WORKERS_MAX}
            step={1}
            value={draft.maxLiveWorkersInput}
            disabled={disabled}
            aria-invalid={validation.maxLiveWorkers}
            aria-describedby={
              validation.maxLiveWorkers
                ? `${maxWorkersHintId} ${maxWorkersErrorId}`
                : maxWorkersHintId
            }
            className={cx(primitives['mono'], primitives['focusRingTight'], css['input'])}
            onChange={(event) => onChange('maxLiveWorkersInput', event.currentTarget.value)}
          />
          <span id={maxWorkersHintId} className={css['fieldHint']}>
            {t('settings.field.maxLiveWorkers.hint')}
          </span>
          {validation.maxLiveWorkers ? (
            <span id={maxWorkersErrorId} className={css['fieldError']}>
              {t('settings.error.maxLiveWorkersRange')}
            </span>
          ) : null}
        </div>

        <SettingsSegmentedField
          labelId={workspaceLabelId}
          hintId={workspaceHintId}
          groupName={`${instanceId}-workspace-mode`}
          label={t('settings.field.defaultWorkspaceMode.label')}
          hint={t('settings.field.defaultWorkspaceMode.hint')}
          value={draft.defaultWorkspaceMode}
          options={SWARM_WORKSPACE_MODES}
          optionLabel={(mode) => t(WORKSPACE_OPTION_KEYS[mode])}
          disabled={disabled}
          onChange={(mode) => onChange('defaultWorkspaceMode', mode)}
        />

        <ExecutorModelFields
          instanceId={instanceId}
          draft={draft}
          validation={validation}
          catalog={catalog}
          effortClearedNotice={effortClearedNotice}
          disabled={disabled}
          t={t}
          {...(onReloadCatalog ? { onReloadCatalog } : {})}
          onModelChange={onExecutorModelChange}
          onEffortChange={(effort) => onChange('executorEffort', effort)}
        />
      </section>

      <section
        className={cx(primitives['col'], css['section'])}
        aria-labelledby={activationGroupId}
      >
        <div className={cx(primitives['rowWrap'], css['sectionHeader'])}>
          <span
            id={activationGroupId}
            className={cx(primitives['pill'], primitives['shrink0'], css['tierBadge'])}
            data-tier="activation"
          >
            {t('settings.tier.activation')}
          </span>
          <span className={css['tierHint']}>{t('settings.tier.activationHint')}</span>
        </div>

        <div className={cx(primitives['col'], primitives['minW0'], css['fieldBlock'])}>
          <label htmlFor={dataDirInputId} className={css['fieldLabel']}>
            {t('settings.field.dataDir.label')}
          </label>
          <input
            id={dataDirInputId}
            type="text"
            value={draft.dataDir}
            disabled={disabled}
            aria-invalid={validation.dataDir}
            aria-describedby={
              validation.dataDir ? `${dataDirHintId} ${dataDirErrorId}` : dataDirHintId
            }
            className={cx(primitives['mono'], primitives['focusRingTight'], css['input'])}
            onChange={(event) => onChange('dataDir', event.currentTarget.value)}
          />
          <span id={dataDirHintId} className={css['fieldHint']}>
            {t('settings.field.dataDir.hint')}
          </span>
          {validation.dataDir ? (
            <span id={dataDirErrorId} className={css['fieldError']}>
              {t('settings.error.dataDirRequired')}
            </span>
          ) : null}
        </div>

        <SettingsSwitchRow
          labelId={channelsLabelId}
          hintId={channelsHintId}
          label={t('settings.field.channels.label')}
          hint={t('settings.field.channels.hint')}
          checked={draft.channels}
          disabled={disabled}
          onLabel={t('settings.state.on')}
          offLabel={t('settings.state.off')}
          onToggle={() => onChange('channels', !draft.channels)}
        />

        <SettingsSegmentedField
          labelId={variantLabelId}
          hintId={variantHintId}
          groupName={`${instanceId}-prompt-variant`}
          label={t('settings.field.variant.label')}
          hint={t('settings.field.variant.hint')}
          value={draft.variant}
          options={SWARM_PROMPT_VARIANTS}
          optionLabel={(variant) => t(VARIANT_OPTION_KEYS[variant])}
          disabled={disabled}
          onChange={(variant) => onChange('variant', variant)}
        />
      </section>
    </>
  )
}
