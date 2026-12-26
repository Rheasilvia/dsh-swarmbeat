import type { Ref } from 'react'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmSettingsFields.module.css'

export interface SettingsSwitchRowProps {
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
}

export function SettingsSwitchRow({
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
}: SettingsSwitchRowProps) {
  return (
    <div className={css['switchRow']}>
      <div className={cx(primitives['col'], primitives['grow'], css['fieldMeta'])}>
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
        className={cx(
          primitives['inlineRow'],
          primitives['shrink0'],
          primitives['focusRing'],
          css['switch'],
        )}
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

export interface SettingsSegmentedFieldProps<Value extends string> {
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
}

export function SettingsSegmentedField<Value extends string>({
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
}: SettingsSegmentedFieldProps<Value>) {
  return (
    <div className={cx(primitives['col'], primitives['minW0'], css['fieldBlock'])}>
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
              <span
                className={cx(primitives['minW0'], primitives['ellipsis'], css['segmentLabel'])}
              >
                {optionLabel(option)}
              </span>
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
