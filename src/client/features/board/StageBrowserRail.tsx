import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useState } from 'react'
import { formatStageRevision, isExplicitStageArtifact, type StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageBrowserRail.module.css'
import { StageFilterControls } from './StageFilterControls.tsx'
import filterCss from './StageFilterControls.module.css'
import { StageThumbImage } from './StageThumbImage.tsx'
import { parentDirectoryOf } from './reel-curation.ts'
import {
  FOLDER_PAGE_STEP,
  INITIAL_FOLDER_ITEMS,
  resolveDefaultExpandedDirs,
  type StageBrowserFilter,
  type StageGroupedResult,
} from './stage-browser.ts'

export interface StageBrowserRailProps {
  readonly id: string
  readonly swarmId: string
  readonly totalCount: number
  readonly grouped: StageGroupedResult
  readonly active: StageArtifactView
  readonly unreadArtifactIds: ReadonlySet<string>
  readonly filter: StageBrowserFilter
  readonly narrow: boolean
  readonly baseId: string
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
  readonly onChangeFilter: (next: StageBrowserFilter) => void
  readonly onSelectArtifact: (artifactId: string) => void
  readonly onClose: () => void
}

export function StageBrowserRail({
  id,
  swarmId,
  totalCount,
  grouped,
  active,
  unreadArtifactIds,
  filter,
  narrow,
  baseId,
  t,
  fetchImpl,
  onChangeFilter,
  onSelectArtifact,
  onClose,
}: StageBrowserRailProps) {
  const [expandedOverrides, setExpandedOverrides] = useState<Readonly<Record<string, boolean>>>({})
  const [groupLimits, setGroupLimits] = useState<Readonly<Record<string, number>>>({})

  useEffect(() => {
    if (!narrow) return undefined
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [narrow, onClose])

  const defaultExpanded = resolveDefaultExpandedDirs(
    grouped.groups,
    parentDirectoryOf(active.target),
    filter.query.trim().length > 0,
  )

  return (
    <aside
      id={id}
      data-testid="swarm-stage-browser-rail"
      data-narrow={narrow ? 'true' : undefined}
      aria-label={t('stage.browserLabel')}
      className={cx(
        primitives['col'],
        primitives['minW0'],
        css['rail'],
        narrow ? css['drawer'] : undefined,
      )}
    >
      {narrow ? (
        <div className={cx(primitives['row'], primitives['shrink0'], css['drawerHeader'])}>
          <span className={primitives['ellipsis']}>{t('stage.browserLabel')}</span>
          <button
            type="button"
            data-testid="swarm-stage-browser-close"
            aria-label={t('stage.browserClose')}
            title={t('stage.browserClose')}
            className={cx(primitives['inlineRow'], primitives['focusRing'], css['closeBtn'])}
            onClick={onClose}
          >
            ×
          </button>
        </div>
      ) : null}

      <StageFilterControls
        filter={filter}
        totalCount={totalCount}
        deliveredCount={grouped.deliveredCount}
        t={t}
        onChangeFilter={onChangeFilter}
      />

      <div className={cx(primitives['col'], primitives['minW0'], css['groups'])}>
        {grouped.groups.map((group, idx) => {
          const isExpanded = expandedOverrides[group.dirPath] ?? defaultExpanded.has(group.dirPath)
          const cap = groupLimits[group.dirPath] ?? INITIAL_FOLDER_ITEMS
          const shownItems = isExpanded ? group.items.slice(0, cap) : []
          const remaining = group.items.length - shownItems.length
          const listId = `${baseId}-dir-${String(idx)}`

          return (
            <div key={group.dirPath} className={primitives['col']}>
              <button
                type="button"
                data-testid="swarm-stage-folder-toggle"
                aria-expanded={isExpanded}
                aria-controls={isExpanded ? listId : undefined}
                className={cx(primitives['focusRingInset'], filterCss['folderBtn'])}
                onClick={() =>
                  setExpandedOverrides((prev) => ({
                    ...prev,
                    [group.dirPath]: !isExpanded,
                  }))
                }
              >
                <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
                <span className={primitives['ellipsis']} title={group.dirPath}>
                  {group.leafLabel}
                </span>
                <span className={cx(primitives['tabular'], filterCss['folderCount'])}>
                  {String(group.items.length)}
                </span>
              </button>

              {isExpanded ? (
                <div id={listId} className={cx(primitives['col'], css['folderList'])}>
                  {shownItems.map((item) => {
                    const selected = item.id === active.id
                    const unread = !selected && unreadArtifactIds.has(item.id)
                    const explicit = isExplicitStageArtifact(item)
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid="swarm-stage-browser-item"
                        data-artifact-id={item.id}
                        data-active={selected ? 'true' : 'false'}
                        data-unread={unread ? 'true' : 'false'}
                        aria-current={selected ? 'true' : undefined}
                        title={`${item.title} · ${item.target}`}
                        className={cx(primitives['focusRingInset'], css['rowBtn'])}
                        onClick={() => {
                          onSelectArtifact(item.id)
                          if (narrow) onClose()
                        }}
                      >
                        <StageThumbImage
                          artifact={item}
                          swarmId={swarmId}
                          target={item.target}
                          size="mini"
                          t={t}
                          fetchImpl={fetchImpl}
                        />
                        <span className={cx(primitives['grow'], primitives['ellipsis'])}>
                          {item.title}
                        </span>
                        {unread ? (
                          <span className={cx(primitives['dot'], css['rowDotUnread'])}>
                            <span className={primitives['srOnly']}>{t('stage.unread')}</span>
                          </span>
                        ) : null}
                        {explicit ? (
                          <span
                            className={cx(primitives['dot'], css['rowDotDelivered'])}
                            title={t('overview.reelDeliveredLabel')}
                          >
                            <span className={primitives['srOnly']}>
                              {t('overview.reelDeliveredLabel')}
                            </span>
                          </span>
                        ) : null}
                        {item.revision > 1 ? (
                          <span
                            className={cx(
                              primitives['shrink0'],
                              primitives['tabular'],
                              css['rowRev'],
                            )}
                          >
                            {formatStageRevision(item.revision)}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                  {remaining > 0 ? (
                    <button
                      type="button"
                      data-testid="swarm-stage-folder-more"
                      className={cx(
                        primitives['tabular'],
                        primitives['focusRingInset'],
                        filterCss['moreBtn'],
                      )}
                      onClick={() =>
                        setGroupLimits((prev) => ({
                          ...prev,
                          [group.dirPath]: cap + FOLDER_PAGE_STEP,
                        }))
                      }
                    >
                      {t('stage.browserShowMore').replaceAll('{count}', String(remaining))}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}

        {grouped.matchedCount === 0 ? (
          <div className={filterCss['empty']}>{t('stage.browserEmpty')}</div>
        ) : null}
      </div>
    </aside>
  )
}
