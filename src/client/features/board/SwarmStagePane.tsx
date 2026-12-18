import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useId, useRef, type KeyboardEvent } from 'react'
import {
  isAllowedStageLoopbackUrl,
  normalizeStageLoopbackUrl,
  type StageArtifactView,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/member-display'
import { MemberIdentityTag } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import { useBoardActions, useBoardState } from './BoardViewContext.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import css from './SwarmStagePane.module.css'

export interface SwarmStagePaneProps {
  readonly t: Translate<SwarmLocaleKey>
}

function renderStageNotice(
  testId: string,
  title: string,
  target: string,
  subtitle?: string,
  isAlert = false,
) {
  return (
    <div
      role={isAlert ? 'alert' : undefined}
      data-testid={testId}
      className={cx(primitives['col'], overviewCss['subCard'], css['notice'])}
    >
      <strong>{title}</strong>
      {subtitle !== undefined ? <span>{subtitle}</span> : null}
      <code className={cx(primitives['mono'], css['pathCode'])}>{target}</code>
    </div>
  )
}

function renderStagePreview(
  artifact: StageArtifactView,
  safeLoopbackUrl: string | null,
  t: Translate<SwarmLocaleKey>,
) {
  if (artifact.workspaceReleased) {
    return renderStageNotice('swarm-stage-released', t('stage.released'), artifact.target)
  }
  if (artifact.kind === 'localhost') {
    if (safeLoopbackUrl === null) {
      return renderStageNotice(
        'swarm-stage-blocked',
        t('stage.blockedUrl'),
        artifact.target,
        undefined,
        true,
      )
    }
    return (
      <iframe
        key={`${artifact.id}:${String(artifact.revision)}`}
        title={artifact.title}
        src={safeLoopbackUrl}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        data-testid="swarm-stage-iframe"
        className={css['frame']}
      />
    )
  }
  return renderStageNotice(
    'swarm-stage-file-card',
    artifact.title,
    artifact.target,
    `${t('stage.pathLabel')}:`,
  )
}

export function SwarmStagePane({ t }: SwarmStagePaneProps) {
  const { snapshot, knownSeqs, stage, stageSelection } = useBoardState()
  const { jumpSeq, selectStageArtifact, toggleStageLive } = useBoardActions()
  const baseId = useId()
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  if (stage.artifacts.length === 0) {
    return (
      <output
        className={cx(tokensCss['swarmTokens'], primitives['emptyBox'])}
        data-testid="swarm-stage-empty"
      >
        <div>{t('stage.emptyTitle')}</div>
        <div>{t('stage.emptyHint')}</div>
      </output>
    )
  }

  const active =
    stage.artifacts.find((item) => item.id === stageSelection.selectedArtifactId) ??
    stage.artifacts[0]!
  const owner =
    snapshot.members.find((m) => m.name.toLowerCase() === active.member.toLowerCase()) ?? null
  const safeUrl =
    active.kind === 'localhost' && isAllowedStageLoopbackUrl(active.target)
      ? normalizeStageLoopbackUrl(active.target)
      : null
  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    overviewCss['subCardActionBtn'],
  )

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number): void {
    const count = stage.artifacts.length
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
    const target = stage.artifacts[next]
    if (target === undefined) return
    selectStageArtifact(target.id)
    tabRefs.current[target.id]?.focus()
  }

  return (
    <div
      className={cx(tokensCss['swarmTokens'], primitives['col'], primitives['minW0'], css['root'])}
    >
      <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['bar'])}>
        <div
          className={cx(primitives['row'], primitives['grow'], css['tabs'])}
          role="tablist"
          aria-label={t('stage.tabsLabel')}
        >
          {stage.artifacts.map((artifact, index) => {
            const selected = artifact.id === active.id
            const unread = !selected && stageSelection.unreadArtifactIds.has(artifact.id)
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
                data-testid="swarm-stage-artifact-tab"
                data-artifact-id={artifact.id}
                data-unread={unread ? 'true' : 'false'}
                className={cx(primitives['inlineRow'], primitives['focusRingInset'], css['tab'])}
                onClick={() => selectStageArtifact(artifact.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
              >
                {unread ? (
                  <span className={cx(primitives['dot'], css['unreadDot'])} aria-hidden="true" />
                ) : null}
                <span>{artifact.title}</span>
                <span className={primitives['tabular']}>{`v${String(artifact.revision)}`}</span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          aria-pressed={stageSelection.followLive}
          data-testid="swarm-stage-live-toggle"
          className={cx(pillBtn, css['liveBtn'])}
          onClick={toggleStageLive}
        >
          {stageSelection.followLive ? t('stage.live') : t('stage.pinned')}
        </button>
      </div>

      <div
        className={cx(
          primitives['rowWrap'],
          primitives['shrink0'],
          overviewCss['subCard'],
          css['bar'],
        )}
      >
        <div className={cx(primitives['rowWrap'], css['tabs'])}>
          <MemberIdentityTag
            memberRole={owner !== null ? resolveMemberDisplayRole(owner) : 'worker'}
            name={active.member}
            size={20}
            killed={owner?.killed ?? false}
          />
          <span className={cx(primitives['pill'], overviewCss['metaTag'])}>
            {active.kind === 'localhost'
              ? t('stage.kindPreview')
              : `${t('stage.kindArtifact')} · ${active.kind}`}
          </span>
          <span className={cx(primitives['pill'], primitives['tabular'], overviewCss['metaTag'])}>
            {`v${String(active.revision)}`}
          </span>
        </div>

        <div className={cx(primitives['rowWrap'], css['tabs'])}>
          {active.seq > 0 && knownSeqs.has(active.seq) ? (
            <button type="button" className={pillBtn} onClick={() => jumpSeq(active.seq)}>
              {`#${String(active.seq)}`}
            </button>
          ) : null}
          {safeUrl !== null && !active.workspaceReleased ? (
            <a href={safeUrl} target="_blank" rel="noopener noreferrer" className={pillBtn}>
              {t('stage.openExternal')}
            </a>
          ) : null}
        </div>
      </div>

      <div
        id={`${baseId}-panel`}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${active.id}`}
        className={cx(primitives['col'], primitives['grow'], primitives['minW0'])}
      >
        {renderStagePreview(active, safeUrl, t)}
      </div>
    </div>
  )
}
