import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RefObject } from 'react'
import type { StageArtifactView } from '@shared'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import css from './StageTopBar.module.css'
import { leafDirectoryLabel, ROOT_DIRECTORY_LABEL } from '@client/features/stage/artifacts/curation'
import type { StageStepState } from '@client/features/stage/artifacts/browser'

export interface StageTopBarProps {
  readonly active: StageArtifactView
  readonly titleId: string
  readonly railId: string
  readonly browserOpen: boolean
  readonly followLive: boolean
  readonly playingArtifactId: string | null
  readonly stepState: StageStepState
  readonly toggleBtnRef: RefObject<HTMLButtonElement | null>
  readonly t: Translate<SwarmLocaleKey>
  readonly onToggleBrowser: () => void
  readonly onSelectArtifact: (artifactId: string) => void
  readonly onToggleLive: () => void
  readonly onPopOutToPip?: (() => void) | undefined
}

export function StageTopBar({
  active,
  titleId,
  railId,
  browserOpen,
  followLive,
  playingArtifactId,
  stepState,
  toggleBtnRef,
  t,
  onToggleBrowser,
  onSelectArtifact,
  onToggleLive,
  onPopOutToPip,
}: StageTopBarProps) {
  const leafDir = leafDirectoryLabel(active.target)
  const total = stepState.items.length
  const displayTitle = active.title.trim().length > 0 ? active.title : active.target

  return (
    <div
      className={cx(
        primitives['rowWrap'],
        primitives['shrink0'],
        primitives['minW0'],
        css['topBar'],
      )}
    >
      <button
        ref={toggleBtnRef}
        type="button"
        aria-expanded={browserOpen}
        aria-controls={browserOpen ? railId : undefined}
        className={cx(primitives['shrink0'], primitives['focusRing'], css['btn'], css['toggle'])}
        onClick={onToggleBrowser}
      >
        {t('stage.browserToggle')}
      </button>

      <div className={cx(primitives['row'], primitives['minW0'], css['crumb'])}>
        {leafDir !== ROOT_DIRECTORY_LABEL ? (
          <span className={cx(primitives['ellipsis'], primitives['shrink0'], css['dir'])}>
            {`${leafDir} /`}
          </span>
        ) : null}
        <span
          id={titleId}
          data-artifact-id={active.id}
          data-active="true"
          title={displayTitle}
          className={cx(primitives['ellipsis'], css['title'])}
        >
          {displayTitle}
        </span>
      </div>

      <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['controls'])}>
        <span className={cx(primitives['shrink0'], primitives['tabular'], css['counter'])}>
          {total > 0 ? `${String(stepState.index + 1)} / ${String(total)}` : '0 / 0'}
        </span>
        <button
          type="button"
          aria-label={t('stage.prevArtifact')}
          title={t('stage.prevArtifact')}
          disabled={stepState.prevId === null}
          className={cx(primitives['focusRing'], css['btn'])}
          onClick={() => {
            if (stepState.prevId !== null) onSelectArtifact(stepState.prevId)
          }}
        >
          ‹
        </button>
        <button
          type="button"
          aria-label={t('stage.nextArtifact')}
          title={t('stage.nextArtifact')}
          disabled={stepState.nextId === null}
          className={cx(primitives['focusRing'], css['btn'])}
          onClick={() => {
            if (stepState.nextId !== null) onSelectArtifact(stepState.nextId)
          }}
        >
          ›
        </button>
        {playingArtifactId !== null ? (
          <span className={cx(primitives['pill'], css['playingBadge'])}>
            {t('stage.playingLocked')}
          </span>
        ) : null}
        <button
          type="button"
          aria-pressed={followLive}
          className={cx(primitives['focusRing'], css['btn'], css['liveBtn'])}
          onClick={onToggleLive}
        >
          {followLive ? t('stage.live') : t('stage.pinned')}
        </button>
        {onPopOutToPip !== undefined ? (
          <button
            type="button"
            data-stage-pip-trigger="board"
            className={cx(primitives['focusRing'], css['btn'])}
            onClick={onPopOutToPip}
          >
            {t('stage.popOutToPip')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
