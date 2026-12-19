import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formatStageRevision, type StageArtifactView, type SwarmMemberView } from '@shared'
import { MemberIdentityTag } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/member-display'
import css from './StageMetaBar.module.css'
import { StageCopyButton } from './StageNotice.tsx'
import overviewCss from './SwarmOverviewPane.module.css'
import { buildStageContentUrl } from './stage-content-url.ts'

function fileBasename(target: string): string {
  const clean = target.trim().replaceAll('\\', '/')
  const idx = clean.lastIndexOf('/')
  return idx >= 0 ? clean.slice(idx + 1) : clean
}

export interface StageMetaBarProps {
  readonly swarmId: string
  readonly active: StageArtifactView
  readonly owner: SwarmMemberView | null
  readonly safeUrl: string | null
  readonly compact: boolean
  readonly knownSeqs: ReadonlySet<number>
  readonly t: Translate<SwarmLocaleKey>
  readonly jumpSeq?: ((seq: number) => void) | undefined
  readonly onRefresh: () => void
  readonly onReferenceArtifact?: ((artifact: StageArtifactView) => void) | undefined
}

export function StageMetaBar({
  swarmId,
  active,
  owner,
  safeUrl,
  compact,
  knownSeqs,
  t,
  jumpSeq,
  onRefresh,
  onReferenceArtifact,
}: StageMetaBarProps) {
  const unavailable = active.workspaceReleased || active.fileMissing === true
  const canRefresh = !unavailable && active.kind !== 'audio' && active.kind !== 'video'
  const canCite = onReferenceArtifact !== undefined && !unavailable
  const downloadHref = buildStageContentUrl({
    swarmId,
    artifactId: active.id,
    revision: active.revision,
  })
  const downloadName = fileBasename(active.target)

  if (compact) {
    return (
      <div data-testid="swarm-stage-compact-bar" className={css['compactBar']}>
        <div className={css['compactInfo']}>
          <span className={css['compactMember']}>{`@${active.member}`}</span>
          <span className={cx(primitives['pill'], primitives['tabular'], css['compactBadge'])}>
            {formatStageRevision(active.revision)}
          </span>
          {active.fileMissing === true ? (
            <span
              data-testid="swarm-stage-missing-badge"
              className={cx(primitives['pill'], css['compactBadge'])}
            >
              {t('stage.missingBadge')}
            </span>
          ) : null}
          {active.source === 'refresh' ? (
            <span className={cx(primitives['pill'], css['compactBadge'])}>
              {t('stage.updated')}
            </span>
          ) : null}
          <span data-testid="swarm-stage-path" title={active.target} className={css['compactPath']}>
            {active.target}
          </span>
        </div>
        <div className={css['compactActions']}>
          {canCite ? (
            <button
              type="button"
              data-testid="swarm-stage-cite"
              aria-label={t('stage.citeToComposer')}
              title={t('stage.citeToComposer')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
              onClick={() => onReferenceArtifact(active)}
            >
              {t('stage.citeToComposer')}
            </button>
          ) : null}
          <StageCopyButton
            dataTestId="swarm-stage-copy-path"
            idleKey="stage.copyPath"
            getText={() => active.target}
            t={t}
            withTitle
            className={cx(primitives['focusRing'], css['compactBtn'])}
          />
          {canRefresh ? (
            <button
              type="button"
              data-testid="swarm-stage-refresh"
              aria-label={t('stage.refresh')}
              title={t('stage.refresh')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
              onClick={onRefresh}
            >
              ↻
            </button>
          ) : null}
          {safeUrl !== null && !unavailable ? (
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('stage.openExternal')}
              title={t('stage.openExternal')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
            >
              ↗
            </a>
          ) : null}
          {active.kind !== 'localhost' && !unavailable ? (
            <a
              href={downloadHref}
              download={downloadName}
              aria-label={t('stage.download')}
              title={t('stage.download')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
            >
              ↓
            </a>
          ) : null}
        </div>
      </div>
    )
  }

  const pillBtn = cx(
    primitives['pill'],
    primitives['tabular'],
    primitives['focusRing'],
    overviewCss['subCardActionBtn'],
  )

  return (
    <div
      data-testid="swarm-stage-meta-bar"
      className={cx(
        primitives['rowWrap'],
        primitives['shrink0'],
        overviewCss['subCard'],
        css['bar'],
      )}
    >
      <div className={cx(primitives['rowWrap'], primitives['minW0'], css['group'])}>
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
          {formatStageRevision(active.revision)}
        </span>
        {active.fileMissing === true ? (
          <span
            data-testid="swarm-stage-missing-badge"
            className={cx(primitives['pill'], overviewCss['metaTag'])}
          >
            {t('stage.missingBadge')}
          </span>
        ) : null}
        {active.source === 'refresh' ? (
          <span className={cx(primitives['pill'], overviewCss['metaTag'])}>
            {t('stage.updated')}
          </span>
        ) : null}
        {active.target.length > 0 ? (
          <code data-testid="swarm-stage-path" title={active.target} className={css['pathCode']}>
            {active.target}
          </code>
        ) : null}
      </div>

      <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['group'])}>
        {active.seq > 0 && knownSeqs.has(active.seq) && jumpSeq !== undefined ? (
          <button type="button" className={pillBtn} onClick={() => jumpSeq(active.seq)}>
            {`#${String(active.seq)}`}
          </button>
        ) : null}
        {canCite ? (
          <button
            type="button"
            data-testid="swarm-stage-cite"
            className={pillBtn}
            onClick={() => onReferenceArtifact(active)}
          >
            {t('stage.citeToComposer')}
          </button>
        ) : null}
        {active.target.length > 0 ? (
          <StageCopyButton
            dataTestId="swarm-stage-copy-path"
            idleKey="stage.copyPath"
            getText={() => active.target}
            t={t}
            className={pillBtn}
          />
        ) : null}
        {canRefresh ? (
          <button
            type="button"
            data-testid="swarm-stage-refresh"
            className={pillBtn}
            onClick={onRefresh}
          >
            {t('stage.refresh')}
          </button>
        ) : null}
        {safeUrl !== null && !unavailable ? (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(pillBtn, css['actionLink'])}
          >
            {t('stage.openExternal')}
          </a>
        ) : null}
        {active.kind !== 'localhost' && !unavailable ? (
          <a href={downloadHref} download={downloadName} className={cx(pillBtn, css['actionLink'])}>
            {t('stage.download')}
          </a>
        ) : null}
      </div>
    </div>
  )
}
