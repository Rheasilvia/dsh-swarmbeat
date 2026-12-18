import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { StageKindIcon } from './StageKindIcon.tsx'
import css from './StageTabBar.module.css'
import overviewCss from './SwarmOverviewPane.module.css'
import { useStageTabStrip } from './useStageTabStrip.ts'

export interface StageTabBarProps {
  readonly artifacts: readonly StageArtifactView[]
  readonly active: StageArtifactView
  readonly unreadArtifactIds: ReadonlySet<string>
  readonly followLive: boolean
  readonly playingArtifactId: string | null
  readonly compact: boolean
  readonly baseId: string
  readonly t: Translate<SwarmLocaleKey>
  readonly selectStageArtifact: (artifactId: string) => void
  readonly toggleStageLive: () => void
  readonly onPopOutToPip?: (() => void) | undefined
}

export function StageTabBar({
  artifacts,
  active,
  unreadArtifactIds,
  followLive,
  playingArtifactId,
  compact,
  baseId,
  t,
  selectStageArtifact,
  toggleStageLive,
  onPopOutToPip,
}: StageTabBarProps) {
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const optionRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const switcherWrapRef = useRef<HTMLDivElement | null>(null)
  const switcherTriggerRef = useRef<HTMLButtonElement | null>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)

  const { listRef, canScrollLeft, canScrollRight, scrollStep } = useStageTabStrip({
    activeId: active.id,
    tabCount: artifacts.length,
    tabRefs,
  })

  useEffect(() => {
    if (!switcherOpen) return undefined
    const onPointerDown = (event: PointerEvent): void => {
      if (
        switcherWrapRef.current !== null &&
        event.target instanceof Node &&
        !switcherWrapRef.current.contains(event.target)
      ) {
        setSwitcherOpen(false)
      }
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setSwitcherOpen(false)
      switcherTriggerRef.current?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [switcherOpen])

  function onOptionKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const count = artifacts.length
    const next =
      event.key === 'ArrowDown'
        ? (index + 1) % count
        : event.key === 'ArrowUp'
          ? (index - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null
    if (next === null) return
    event.preventDefault()
    const target = artifacts[next]
    if (target !== undefined) optionRefs.current[target.id]?.focus()
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const count = artifacts.length
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % count
        : event.key === 'ArrowLeft'
          ? (index - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null
    if (next === null) return
    event.preventDefault()
    const target = artifacts[next]
    if (target === undefined) return
    selectStageArtifact(target.id)
    tabRefs.current[target.id]?.focus()
  }

  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    overviewCss['subCardActionBtn'],
  )

  return (
    <div
      className={cx(
        primitives['rowWrap'],
        primitives['shrink0'],
        css['bar'],
        compact ? css['compactBar'] : undefined,
      )}
    >
      <div
        className={cx(primitives['row'], primitives['grow'], primitives['minW0'], css['tabStrip'])}
      >
        {canScrollLeft ? (
          <button
            type="button"
            data-testid="swarm-stage-tabs-prev"
            aria-label={t('stage.scrollTabsLeft')}
            title={t('stage.scrollTabsLeft')}
            className={cx(
              primitives['inlineRow'],
              primitives['shrink0'],
              primitives['focusRing'],
              css['tabScrollBtn'],
            )}
            onClick={() => scrollStep(-1)}
          >
            ‹
          </button>
        ) : null}
        <div
          ref={listRef}
          className={cx(primitives['row'], primitives['grow'], primitives['minW0'], css['tabs'])}
          role="tablist"
          aria-label={t('stage.tabsLabel')}
          data-fade-left={canScrollLeft ? 'true' : undefined}
          data-fade-right={canScrollRight ? 'true' : undefined}
        >
          {artifacts.map((artifact, index) => {
            const selected = artifact.id === active.id
            const unread = !selected && unreadArtifactIds.has(artifact.id)
            return (
              <button
                key={artifact.id}
                ref={(el) => {
                  tabRefs.current[artifact.id] = el
                }}
                id={`${baseId}-tab-${artifact.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${baseId}-panel`}
                tabIndex={selected ? 0 : -1}
                title={`${artifact.title} · v${String(artifact.revision)}`}
                data-testid="swarm-stage-artifact-tab"
                data-artifact-id={artifact.id}
                data-unread={unread ? 'true' : 'false'}
                className={cx(
                  primitives['inlineRow'],
                  primitives['focusRingInset'],
                  css['tab'],
                  compact ? css['compactTab'] : undefined,
                )}
                onClick={() => selectStageArtifact(artifact.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                {unread ? (
                  <span className={cx(primitives['dot'], css['unreadDot'])} aria-hidden="true" />
                ) : null}
                <StageKindIcon
                  kind={artifact.kind}
                  target={artifact.target}
                  className={css['kindIcon']}
                />
                <span>{artifact.title}</span>
                {artifact.revision > 1 ? (
                  <span className={primitives['tabular']}>{`v${String(artifact.revision)}`}</span>
                ) : null}
              </button>
            )
          })}
        </div>
        {canScrollRight ? (
          <button
            type="button"
            data-testid="swarm-stage-tabs-next"
            aria-label={t('stage.scrollTabsRight')}
            title={t('stage.scrollTabsRight')}
            className={cx(
              primitives['inlineRow'],
              primitives['shrink0'],
              primitives['focusRing'],
              css['tabScrollBtn'],
            )}
            onClick={() => scrollStep(1)}
          >
            ›
          </button>
        ) : null}
        {artifacts.length > 1 ? (
          <div ref={switcherWrapRef} className={css['switcherWrap']}>
            <button
              ref={switcherTriggerRef}
              type="button"
              data-testid="swarm-stage-switcher-trigger"
              aria-expanded={switcherOpen}
              aria-label={t('stage.switcherLabel')}
              title={t('stage.switcherLabel')}
              className={cx(
                primitives['inlineRow'],
                primitives['tabular'],
                primitives['focusRing'],
                css['switcherTrigger'],
              )}
              onClick={() => setSwitcherOpen((open) => !open)}
            >
              <span>{String(artifacts.length)}</span>
              <span aria-hidden="true">▾</span>
            </button>
            {switcherOpen ? (
              <div
                aria-label={t('stage.switcherLabel')}
                data-testid="swarm-stage-switcher-menu"
                className={css['switcherMenu']}
              >
                {artifacts.map((artifact, optionIndex) => {
                  const selected = artifact.id === active.id
                  const unread = !selected && unreadArtifactIds.has(artifact.id)
                  return (
                    <button
                      key={artifact.id}
                      ref={(el) => {
                        optionRefs.current[artifact.id] = el
                      }}
                      type="button"
                      aria-current={selected ? 'true' : undefined}
                      data-testid="swarm-stage-switcher-item"
                      data-selected={selected ? 'true' : 'false'}
                      className={cx(primitives['focusRingInset'], css['switcherItem'])}
                      onClick={() => {
                        selectStageArtifact(artifact.id)
                        setSwitcherOpen(false)
                      }}
                      onKeyDown={(event) => onOptionKeyDown(event, optionIndex)}
                    >
                      {unread ? (
                        <span
                          className={cx(primitives['dot'], css['unreadDot'])}
                          aria-hidden="true"
                        />
                      ) : null}
                      <StageKindIcon
                        kind={artifact.kind}
                        target={artifact.target}
                        className={css['kindIcon']}
                      />
                      <span className={css['switcherText']}>
                        <span className={css['switcherTitle']}>{artifact.title}</span>
                        <span className={css['switcherMeta']}>
                          {`@${artifact.member} · ${artifact.target}${
                            artifact.revision > 1 ? ` · v${String(artifact.revision)}` : ''
                          }`}
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={cx(primitives['row'], primitives['shrink0'], css['actions'])}>
        {playingArtifactId !== null ? (
          <span
            data-testid="swarm-stage-playing-locked"
            className={cx(primitives['pill'], overviewCss['metaTag'], css['playingBadge'])}
          >
            {t('stage.playingLocked')}
          </span>
        ) : null}
        <button
          type="button"
          aria-pressed={followLive}
          data-testid="swarm-stage-live-toggle"
          className={cx(pillBtn, css['liveBtn'])}
          onClick={toggleStageLive}
        >
          {followLive ? t('stage.live') : t('stage.pinned')}
        </button>
        {onPopOutToPip !== undefined ? (
          <button
            type="button"
            data-testid="swarm-stage-pop-out"
            className={pillBtn}
            onClick={onPopOutToPip}
          >
            {t('stage.popOutToPip')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
