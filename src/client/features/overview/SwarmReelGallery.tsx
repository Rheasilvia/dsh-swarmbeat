import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useEffect, useId, useMemo, useState } from 'react'
import {
  formatStageRevision,
  inferStageArtifactKind,
  type StageSnapshot,
  type SwarmProjectionSnapshot,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/members'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import { StageThumbImage } from '@client/features/stage/viewers/StageThumbImage'
import css from './SwarmReelGallery.module.css'
import {
  curateOverviewReelEntries,
  leafDirectoryLabel,
} from '@client/features/stage/artifacts/curation'

export interface SwarmReelGalleryProps {
  readonly snapshot: SwarmProjectionSnapshot
  readonly knownSeqs: ReadonlySet<number>
  readonly stage: StageSnapshot
  readonly onJumpSeq: (seq: number) => void
  readonly onOpenStageArtifact: (artifactId: string) => void
  readonly onOpenStageBrowser: () => void
  readonly t: Translate<SwarmLocaleKey>
  readonly fetchImpl?: typeof fetch | undefined
}

const DESKTOP_SLOTS = 5
const NARROW_SLOTS = 2
const NARROW_PX = 620

export function SwarmReelGallery({
  snapshot,
  knownSeqs,
  stage,
  onJumpSeq: jumpSeq,
  onOpenStageArtifact: openStageArtifact,
  onOpenStageBrowser: openStageBrowser,
  t,
  fetchImpl,
}: SwarmReelGalleryProps) {
  const gridId = useId()
  const [sectionEl, setSectionEl] = useState<HTMLElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  const curated = useMemo(() => curateOverviewReelEntries(stage.artifacts), [stage.artifacts])

  useEffect(() => {
    if (sectionEl === null || typeof ResizeObserver === 'undefined') return undefined
    const sync = (width: number): void => {
      if (width > 0) setNarrow(width < NARROW_PX)
    }
    sync(sectionEl.getBoundingClientRect().width)
    const observer = new ResizeObserver((entries) => {
      sync(entries[0]?.contentRect.width ?? sectionEl.getBoundingClientRect().width)
    })
    observer.observe(sectionEl)
    return () => observer.disconnect()
  }, [sectionEl])

  if (curated.totalCount === 0) return null

  const slots = narrow ? NARROW_SLOTS : DESKTOP_SLOTS
  const needsTail = curated.totalCount > slots
  const visibleCount = needsTail ? Math.max(1, slots - 1) : curated.totalCount
  const shown = curated.entries.slice(0, visibleCount)
  const remaining = Math.max(0, curated.totalCount - shown.length)
  const remainingExplicit = Math.max(
    0,
    curated.explicitCount - shown.filter((entry) => entry.explicit).length,
  )
  const totalStr = String(curated.totalCount)
  const foldersStr = String(curated.folderCount)
  const metaSummary =
    curated.mode === 'explicit'
      ? t('overview.reelMeta')
          .replaceAll('{delivered}', String(curated.explicitCount))
          .replaceAll('{total}', totalStr)
          .replaceAll('{folders}', foldersStr)
      : t('overview.reelMetaFallback')
          .replaceAll('{total}', totalStr)
          .replaceAll('{folders}', foldersStr)

  const titleText = t(curated.mode === 'explicit' ? 'overview.reel' : 'overview.reelFallback')

  return (
    <section
      ref={setSectionEl}
      className={cx(primitives['col'], primitives['minW0'], css['section'])}
      aria-label={titleText}
    >
      <div className={cx(primitives['rowWrap'], primitives['minW0'], css['header'])}>
        <button
          type="button"
          className={cx(primitives['inlineRow'], primitives['focusRing'], css['collapse'])}
          aria-expanded={!collapsed}
          aria-controls={!collapsed ? gridId : undefined}
          onClick={() => setCollapsed((prev) => !prev)}
        >
          <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
          <span>{titleText}</span>
        </button>
        <span
          className={cx(
            primitives['pill'],
            primitives['shrink0'],
            css['mode'],
            curated.mode === 'fallback' ? css['modeAlt'] : undefined,
          )}
        >
          {t(
            curated.mode === 'explicit'
              ? 'overview.reelModeDelivered'
              : 'overview.reelModeFallback',
          )}
        </span>
        <span className={cx(primitives['tabular'], css['meta'])}>{metaSummary}</span>
        {collapsed ? (
          <button
            type="button"
            className={cx(
              primitives['pill'],
              primitives['tabular'],
              primitives['focusRing'],
              css['viewAll'],
            )}
            onClick={openStageBrowser}
          >
            {t('overview.reelViewAll').replaceAll('{count}', totalStr)}
          </button>
        ) : null}
      </div>

      {!collapsed ? (
        <div
          id={gridId}
          data-slots={String(slots)}
          className={cx(primitives['minW0'], css['row'], narrow ? css['narrow'] : undefined)}
        >
          {shown.map((entry) => {
            const artifact = entry.artifact
            const owner =
              snapshot.members.find(
                (member) => member.name.toLowerCase() === artifact.member.toLowerCase(),
              ) ?? null
            const canJumpSeq = entry.seq > 0 && knownSeqs.has(entry.seq)
            return (
              <article
                key={entry.key}
                className={cx(primitives['col'], primitives['minW0'], css['card'])}
              >
                <StageThumbImage
                  artifact={artifact}
                  swarmId={snapshot.swarmId}
                  fallbackKind={inferStageArtifactKind(entry.target) ?? 'image'}
                  target={entry.target}
                  t={t}
                  fetchImpl={fetchImpl}
                />
                <div className={cx(primitives['row'], primitives['minW0'], css['line'])}>
                  <button
                    type="button"
                    className={cx(primitives['grow'], primitives['ellipsis'], css['title'])}
                    onClick={() => openStageArtifact(artifact.id)}
                  >
                    {entry.title}
                  </button>
                  {canJumpSeq ? (
                    <button
                      type="button"
                      className={cx(
                        primitives['pill'],
                        primitives['shrink0'],
                        primitives['tabular'],
                        primitives['focusRing'],
                        css['seq'],
                      )}
                      onClick={() => jumpSeq(entry.seq)}
                    >
                      {`#${String(entry.seq)}`}
                    </button>
                  ) : null}
                </div>
                <div className={cx(primitives['row'], primitives['minW0'], css['metaLine'])}>
                  <MemberAvatar
                    memberRole={owner !== null ? resolveMemberDisplayRole(owner) : 'worker'}
                    name={artifact.member}
                    size={16}
                    killed={owner?.killed ?? false}
                  />
                  <span
                    className={cx(primitives['grow'], primitives['ellipsis'])}
                    title={entry.target}
                  >
                    {leafDirectoryLabel(entry.target)}
                  </span>
                  {entry.explicit ? (
                    <span
                      className={cx(primitives['dot'], css['dot'])}
                      title={t('overview.reelDeliveredLabel')}
                    >
                      <span className={primitives['srOnly']}>
                        {t('overview.reelDeliveredLabel')}
                      </span>
                    </span>
                  ) : null}
                  {artifact.revision > 1 ? (
                    <span className={cx(primitives['tabular'], primitives['shrink0'], css['rev'])}>
                      {formatStageRevision(artifact.revision)}
                    </span>
                  ) : null}
                </div>
              </article>
            )
          })}

          {needsTail ? (
            <button
              type="button"
              className={cx(primitives['col'], primitives['focusRing'], css['tail'])}
              onClick={openStageBrowser}
            >
              <span className={cx(primitives['tabular'], css['tailN'])}>
                {`+${String(remaining)}`}
              </span>
              <span className={css['tailSub']}>
                {t('overview.reelTailSummary').replaceAll('{folders}', foldersStr)}
              </span>
              {remainingExplicit > 0 ? (
                <span className={cx(primitives['tabular'], css['tailExp'])}>
                  {t('overview.reelTailExplicit').replaceAll('{count}', String(remainingExplicit))}
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
