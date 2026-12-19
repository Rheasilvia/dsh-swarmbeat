import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  formatStageRevision,
  isAllowedStageLoopbackUrl,
  normalizeStageLoopbackUrl,
  normalizeStageRelativePath,
  type ReelFrameView,
} from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/member-display'
import { MemberIdentityTag } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import { useBoardActions, useBoardState } from './BoardViewContext.tsx'
import css from './SwarmOverviewPane.module.css'

export interface SwarmReelGalleryProps {
  readonly t: Translate<SwarmLocaleKey>
  readonly reel?: { readonly frames: readonly ReelFrameView[] }
}

interface ReelEntry {
  readonly key: string
  readonly title: string
  readonly target: string
  readonly badge?: string
  readonly member?: string
  readonly artifactId?: string
  readonly seq: number
}

function normalizeReelTarget(raw: string): string {
  if (isAllowedStageLoopbackUrl(raw)) {
    return normalizeStageLoopbackUrl(raw)
  }
  try {
    return normalizeStageRelativePath(raw)
  } catch {
    return raw.trim().replaceAll('\\', '/')
  }
}

export function SwarmReelGallery({ t, reel }: SwarmReelGalleryProps) {
  const { snapshot, knownSeqs, stage } = useBoardState()
  const { jumpSeq, openStageArtifact } = useBoardActions()

  const stageTargets = new Set(stage.artifacts.map((item) => normalizeReelTarget(item.target)))
  const entries: ReelEntry[] = [
    ...stage.artifacts.map((item) => ({
      key: item.id,
      title: item.title,
      target: item.target,
      badge: `${item.kind} · ${formatStageRevision(item.revision)}`,
      member: item.member,
      artifactId: item.id,
      seq: item.seq,
    })),
    ...(reel?.frames ?? [])
      .filter((frame) => !stageTargets.has(normalizeReelTarget(frame.path)))
      .map((frame) => ({
        key: `${frame.path}:${String(frame.seq)}`,
        title: frame.caption,
        target: frame.path,
        seq: frame.seq,
      })),
  ]

  if (entries.length === 0) return null

  return (
    <section
      className={cx(primitives['col'], primitives['minW0'], css['overviewSection'])}
      aria-label={t('overview.reel')}
    >
      <h4 className={css['sectionHeading']}>{t('overview.reel')}</h4>
      <div className={cx(primitives['minW0'], css['overviewGrid'])}>
        {entries.map((entry) => {
          const owner =
            entry.member !== undefined
              ? (snapshot.members.find(
                  (m) => m.name.toLowerCase() === entry.member?.toLowerCase(),
                ) ?? null)
              : null
          const canJumpSeq = entry.seq > 0 && knownSeqs.has(entry.seq)
          return (
            <article
              key={entry.key}
              className={cx(primitives['col'], primitives['minW0'], css['subCard'])}
            >
              <div className={cx(primitives['row'], css['subCardHead'])}>
                {entry.artifactId !== undefined ? (
                  <button
                    type="button"
                    className={cx(
                      primitives['ellipsis'],
                      primitives['focusRing'],
                      css['reelCardBtn'],
                    )}
                    onClick={() => openStageArtifact(entry.artifactId!)}
                  >
                    {entry.title}
                  </button>
                ) : (
                  <strong className={cx(primitives['ellipsis'], css['subCardTitle'])}>
                    {entry.title}
                  </strong>
                )}
                {entry.badge !== undefined ? (
                  <span
                    className={cx(
                      primitives['pill'],
                      primitives['shrink0'],
                      primitives['tabular'],
                      css['metaTag'],
                    )}
                  >
                    {entry.badge}
                  </span>
                ) : null}
              </div>
              <p className={cx(primitives['mono'], css['subCardBody'])}>{entry.target}</p>
              {entry.member !== undefined ? (
                <div className={cx(primitives['rowWrap'], css['subCardOwners'])}>
                  <MemberIdentityTag
                    memberRole={owner !== null ? resolveMemberDisplayRole(owner) : 'worker'}
                    name={entry.member}
                    size={20}
                    killed={owner?.killed ?? false}
                  />
                </div>
              ) : null}
              {canJumpSeq ? (
                <div className={cx(primitives['rowWrap'], css['subCardActions'])}>
                  <button
                    type="button"
                    className={cx(
                      primitives['inlineRow'],
                      primitives['pill'],
                      primitives['tabular'],
                      primitives['focusRing'],
                      css['subCardActionBtn'],
                    )}
                    onClick={() => jumpSeq(entry.seq)}
                  >
                    {`#${String(entry.seq)}`}
                  </button>
                </div>
              ) : null}
            </article>
          )
        })}
      </div>
    </section>
  )
}
