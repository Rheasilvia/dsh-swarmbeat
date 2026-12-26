import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { KeyboardEvent, RefObject } from 'react'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageFilterControls.module.css'
import {
  STAGE_KIND_GROUP_OPTIONS,
  type StageBrowserFilter,
} from '@client/features/stage/artifacts/browser'

export interface StageFilterControlsProps {
  readonly filter: StageBrowserFilter
  readonly totalCount: number
  readonly deliveredCount: number
  readonly t: Translate<SwarmLocaleKey>
  readonly searchInputRef?: RefObject<HTMLInputElement | null> | undefined
  readonly onSearchKeyDown?: ((event: KeyboardEvent<HTMLInputElement>) => void) | undefined
  readonly onChangeFilter: (next: StageBrowserFilter) => void
}

export function StageFilterControls({
  filter,
  totalCount,
  deliveredCount,
  t,
  searchInputRef,
  onSearchKeyDown,
  onChangeFilter,
}: StageFilterControlsProps) {
  return (
    <div className={cx(primitives['col'], primitives['shrink0'], css['wrap'])}>
      <input
        ref={searchInputRef}
        type="search"
        value={filter.query}
        aria-label={t('stage.browserSearchLabel')}
        placeholder={t('stage.browserSearch')}
        className={cx(primitives['focusRingInset'], css['search'])}
        onKeyDown={onSearchKeyDown}
        onChange={(event) => onChangeFilter({ ...filter, query: event.target.value })}
      />
      <div className={css['seg']}>
        <button
          type="button"
          aria-pressed={filter.scope === 'all'}
          className={cx(primitives['tabular'], primitives['focusRingInset'], css['segBtn'])}
          onClick={() => onChangeFilter({ ...filter, scope: 'all' })}
        >
          {`${t('board.filterAll')} (${String(totalCount)})`}
        </button>
        <button
          type="button"
          aria-pressed={filter.scope === 'delivered'}
          className={cx(primitives['tabular'], primitives['focusRingInset'], css['segBtn'])}
          onClick={() => onChangeFilter({ ...filter, scope: 'delivered' })}
        >
          {`${t('stage.browserDelivered')} (${String(deliveredCount)})`}
        </button>
      </div>
      <div className={cx(primitives['rowWrap'], css['chips'])}>
        {STAGE_KIND_GROUP_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            aria-pressed={filter.kindGroup === opt.id}
            className={cx(primitives['focusRingInset'], css['chip'])}
            onClick={() => onChangeFilter({ ...filter, kindGroup: opt.id })}
          >
            {t(opt.labelKey)}
          </button>
        ))}
      </div>
    </div>
  )
}
