import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Ref } from 'react'
import {
  SWARM_MAX_LIVE_WORKERS_MAX,
  SWARM_MAX_LIVE_WORKERS_MIN,
  SWARM_PROMPT_VARIANTS,
  SWARM_WORKSPACE_MODES,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './SwarmSettingsPopover.module.css'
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

function SettingsSwitchRow({
  labelId,
  hintId,
  label,
  hint,
  checked,
  disabled,
  onLabel,
  offLabel,
  buttonRef,
  onToggle,
}: {
  readonly labelId: string
  readonly hintId: string
  readonly label: string
  readonly hint: string
  readonly checked: boolean
  readonly disabled: boolean
  readonly onLabel: string
  readonly offLabel: string
  readonly buttonRef?: Ref<HTMLButtonElement>
  readonly onToggle: () => void
}) {
  return (
    <div className={css['switchRow']}>
      <div className={css['fieldMeta']}>
        <span id={labelId} className={css['fieldLabel']}>
          {label}
        </span>
        <span id={hintId} className={css['fieldHint']}>
          {hint}
        </span>
      </div>
      <button
        ref={buttonRef}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        disabled={disabled}
        className={css['switch']}
        data-checked={checked}
        onClick={onToggle}
      >
        <span className={css['switchThumb']} aria-hidden="true" />
        <span className={css['switchState']} aria-hidden="true">
          {checked ? onLabel : offLabel}
        </span>
      </button>
    </div>
  )
}

function SettingsSegmentedField<Value extends string>({
  labelId,
  hintId,
  groupName,
  label,
  hint,
  value,
  options,
  optionLabel,
  disabled,
  onChange,
}: {
  readonly labelId: string
  readonly hintId: string
  readonly groupName: string
  readonly label: string
  readonly hint: string
  readonly value: Value
  readonly options: readonly Value[]
  readonly optionLabel: (option: Value) => string
  readonly disabled: boolean
  readonly onChange: (next: Value) => void
}) {
  return (
    <div className={css['fieldBlock']}>
      <span id={labelId} className={css['fieldLabel']}>
        {label}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={hintId}
        className={css['segmentedGroup']}
      >
        {options.map((option) => {
          const selected = value === option
          return (
            <label
              key={option}
              className={css['segment']}
              data-selected={selected}
              data-disabled={disabled}
            >
              <input
                type="radio"
                name={groupName}
                value={option}
                checked={selected}
                disabled={disabled}
                className={css['radioInput']}
                onChange={() => onChange(option)}
              />
              <span className={css['segmentLabel']}>{optionLabel(option)}</span>
            </label>
          )
        })}
      </div>
      <span id={hintId} className={css['fieldHint']}>
        {hint}
      </span>
    </div>
  )
}

export interface SwarmSettingsFieldsProps {
  readonly instanceId: string
  readonly draft: SwarmSettingsDraft
  readonly validation: SwarmSettingsValidationErrors
  readonly disabled: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly initialControlRef: Ref<HTMLButtonElement>
  readonly onChange: <K extends keyof SwarmSettingsDraft>(
    key: K,
    value: SwarmSettingsDraft[K],
  ) => void
}

export function SwarmSettingsFields({
  instanceId,
  draft,
  validation,
  disabled,
  t,
  initialControlRef,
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
      <section className={css['section']} aria-labelledby={liveGroupId}>
        <div className={css['sectionHeader']}>
          <span id={liveGroupId} className={css['tierBadge']} data-tier="live">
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

        <div className={css['fieldBlock']}>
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
            className={css['input']}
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
      </section>

      <section className={css['section']} aria-labelledby={activationGroupId}>
        <div className={css['sectionHeader']}>
          <span id={activationGroupId} className={css['tierBadge']} data-tier="activation">
            {t('settings.tier.activation')}
          </span>
          <span className={css['tierHint']}>{t('settings.tier.activationHint')}</span>
        </div>

        <div className={css['fieldBlock']}>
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
            className={css['input']}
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
