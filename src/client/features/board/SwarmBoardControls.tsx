import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { memo } from 'react'
import type { BoardSearchDirection } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmBoardFeed.module.css'
import { isQuickFilterEqual, type BoardChannelFilter, type BoardQuickFilter } from './filter.ts'

const ALL_CHANNELS_VALUE = '__all__'

const QUICK_FILTER_PRESETS: ReadonlyArray<{
  readonly key: string
  readonly filter: BoardQuickFilter
  readonly labelKey: SwarmLocaleKey
}> = [
  { key: 'all', filter: { kind: 'all' }, labelKey: 'board.filterAll' },
  { key: 'milestones', filter: { kind: 'milestones' }, labelKey: 'board.filterMilestones' },
  { key: 'checkpoint', filter: { kind: 'checkpoint' }, labelKey: 'board.filterCheckpoint' },
  { key: 'done', filter: { kind: 'done' }, labelKey: 'board.filterDone' },
]

const DIRECTION_OPTIONS: ReadonlyArray<{
  readonly value: BoardSearchDirection
  readonly labelKey: SwarmLocaleKey
}> = [
  { value: 'authored', labelKey: 'board.dir.authored' },
  { value: 'addressed', labelKey: 'board.dir.addressed' },
  { value: 'either', labelKey: 'board.dir.either' },
]

export interface SwarmBoardControlsProps {
  readonly channels: readonly string[]
  readonly authors: readonly string[]
  readonly hasMessages: boolean
  readonly hasCheckpointPosts: boolean
  readonly channelFilter: BoardChannelFilter
  readonly quickFilter: BoardQuickFilter
  readonly memberDirection: BoardSearchDirection
  readonly searchQuery: string
  readonly follow: boolean
  readonly t: Translate<SwarmLocaleKey>
  readonly onChannelFilterChange: (next: BoardChannelFilter) => void
  readonly onSearchQueryChange: (next: string) => void
  readonly onToggleFollow: () => void
  readonly onToggleQuickFilter: (next: BoardQuickFilter) => void
  readonly onMemberDirectionChange: (next: BoardSearchDirection) => void
  readonly onClearFilters: () => void
}

export const SwarmBoardControls = memo(function SwarmBoardControls({
  channels,
  authors,
  hasMessages,
  hasCheckpointPosts,
  channelFilter,
  quickFilter,
  memberDirection,
  searchQuery,
  follow,
  t,
  onChannelFilterChange,
  onSearchQueryChange,
  onToggleFollow,
  onToggleQuickFilter,
  onMemberDirectionChange,
  onClearFilters,
}: SwarmBoardControlsProps) {
  const visibleQuickFilterPresets = hasCheckpointPosts
    ? QUICK_FILTER_PRESETS
    : QUICK_FILTER_PRESETS.filter((preset) => preset.key !== 'checkpoint')
  const hasActiveFilter =
    channelFilter.kind !== 'all' || quickFilter.kind !== 'all' || searchQuery.trim().length > 0

  return (
    <div
      className={cx(
        primitives['col'],
        primitives['shrink0'],
        primitives['minW0'],
        css['boardControls'],
      )}
    >
      <div className={cx(primitives['row'], primitives['minW0'], css['toolbar'])}>
        {channels.length > 1 ? (
          <select
            aria-label={t('board.channelLabel')}
            className={cx(primitives['focusRing'], css['channelSelect'])}
            value={channelFilter.kind === 'all' ? ALL_CHANNELS_VALUE : channelFilter.channel}
            onChange={(event) => {
              const value = event.target.value
              onChannelFilterChange(
                value === ALL_CHANNELS_VALUE
                  ? { kind: 'all' }
                  : { kind: 'channel', channel: value },
              )
            }}
          >
            <option value={ALL_CHANNELS_VALUE}>{t('board.allChannels')}</option>
            {channels.map((ch) => (
              <option key={ch} value={ch}>
                {`#${ch}`}
              </option>
            ))}
          </select>
        ) : null}

        <input
          type="search"
          aria-label={t('board.searchLabel')}
          placeholder={t('board.searchPlaceholder')}
          className={css['searchInput']}
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.target.value)}
        />

        <button
          type="button"
          aria-pressed={follow}
          className={cx(
            primitives['inlineRow'],
            primitives['shrink0'],
            primitives['focusRing'],
            css['followButton'],
          )}
          onClick={onToggleFollow}
        >
          <span className={cx(primitives['dot'], css['followDot'])} aria-hidden="true" />
          <span>{follow ? t('board.followOn') : t('board.followOff')}</span>
        </button>
      </div>

      {hasMessages ? (
        <div className={cx(primitives['minW0'], css['filterStrip'])}>
          {visibleQuickFilterPresets.map((preset) => (
            <button
              key={preset.key}
              type="button"
              className={cx(
                primitives['pill'],
                primitives['shrink0'],
                primitives['focusRingInset'],
                css['filterChip'],
              )}
              aria-pressed={isQuickFilterEqual(quickFilter, preset.filter)}
              onClick={() => onToggleQuickFilter(preset.filter)}
            >
              {t(preset.labelKey)}
            </button>
          ))}
          {authors.map((author) => {
            const agentFilter: BoardQuickFilter = { kind: 'agent', agent: author }
            return (
              <button
                key={author}
                type="button"
                className={cx(
                  primitives['pill'],
                  primitives['shrink0'],
                  primitives['focusRingInset'],
                  css['filterChip'],
                )}
                aria-pressed={isQuickFilterEqual(quickFilter, agentFilter)}
                onClick={() => onToggleQuickFilter(agentFilter)}
              >
                {`@${author}`}
              </button>
            )
          })}
        </div>
      ) : null}

      {quickFilter.kind === 'agent' || hasActiveFilter ? (
        <div className={cx(primitives['rowWrap'], css['directionBar'])}>
          {quickFilter.kind === 'agent' ? (
            <fieldset aria-label={t('board.dir.label')} className={css['directionGroup']}>
              {DIRECTION_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={memberDirection === opt.value}
                  className={cx(
                    primitives['pill'],
                    primitives['focusRingInset'],
                    css['filterChip'],
                  )}
                  onClick={() => onMemberDirectionChange(opt.value)}
                >
                  {t(opt.labelKey)}
                </button>
              ))}
            </fieldset>
          ) : null}
          {hasActiveFilter ? (
            <button
              type="button"
              className={cx(primitives['pill'], primitives['focusRingInset'], css['clearButton'])}
              onClick={onClearFilters}
            >
              {t('board.clearFilters')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
})
