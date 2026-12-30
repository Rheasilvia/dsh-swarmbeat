import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { formatStageRevision, type StageArtifactView, type SwarmMemberView } from '@shared'
import { MemberIdentityTag } from '@client/components/MemberAvatar'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import type { SwarmLocaleKey } from '@client/domain/locales'
import { resolveMemberDisplayRole } from '@client/domain/members'
import css from './StageMetaBar.module.css'
import { StageCopyButton } from './StageNotice.tsx'
import { buildStageContentUrl } from '@client/features/stage/artifacts/url'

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
  readonly showCodeWrap?: boolean | undefined
  readonly codeWrap?: boolean | undefined
  readonly onToggleCodeWrap?: (() => void) | undefined
  readonly fallbackCopyText?: (() => string) | null | undefined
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
  showCodeWrap = false,
  codeWrap = false,
  onToggleCodeWrap,
  fallbackCopyText = null,
}: StageMetaBarProps) {
  const canRefresh = active.kind !== 'audio' && active.kind !== 'video'
  const canCite = onReferenceArtifact !== undefined
  const downloadHref = buildStageContentUrl({
    swarmId,
    artifactId: active.id,
    revision: active.revision,
  })
  const downloadName = fileBasename(active.target)

  const revText = formatStageRevision(active.revision)
  const revTitle =
    active.generationId !== undefined ? `${revText} · ${active.generationId}` : undefined

  if (compact) {
    return (
      <div className={css['compactBar']}>
        <div className={css['compactInfo']}>
          <span className={css['compactMember']}>{`@${active.member}`}</span>
          <span
            title={revTitle}
            className={cx(primitives['pill'], primitives['tabular'], css['compactBadge'])}
          >
            {revText}
          </span>
          {active.source === 'refresh' ? (
            <span className={cx(primitives['pill'], css['compactBadge'])}>
              {t('stage.updated')}
            </span>
          ) : null}
          <span title={active.target} className={css['compactPath']}>
            {active.target}
          </span>
        </div>
        <div className={css['compactActions']}>
          {showCodeWrap && onToggleCodeWrap !== undefined ? (
            <button
              type="button"
              aria-pressed={codeWrap}
              title={codeWrap ? t('stage.codeUnwrap') : t('stage.codeWrap')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
              onClick={onToggleCodeWrap}
            >
              {t('stage.wrap')}
            </button>
          ) : null}
          {fallbackCopyText !== null ? (
            <StageCopyButton
              key={active.id}
              idleKey="stage.copy"
              getText={fallbackCopyText}
              t={t}
              withTitle
              className={cx(primitives['focusRing'], css['compactBtn'])}
            />
          ) : null}
          {canCite ? (
            <button
              type="button"
              aria-label={t('stage.citeToComposer')}
              title={t('stage.citeToComposer')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
              onClick={() => onReferenceArtifact(active)}
            >
              {t('stage.citeToComposer')}
            </button>
          ) : null}
          <StageCopyButton
            idleKey="stage.copyPath"
            getText={() => active.target}
            t={t}
            withTitle
            className={cx(primitives['focusRing'], css['compactBtn'])}
          />
          {canRefresh ? (
            <button
              type="button"
              aria-label={t('stage.refresh')}
              title={t('stage.refresh')}
              className={cx(primitives['focusRing'], css['compactBtn'])}
              onClick={onRefresh}
            >
              ↻
            </button>
          ) : null}
          {safeUrl !== null ? (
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
          {active.kind !== 'localhost' ? (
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
    primitives['subCardActionBtn'],
  )

  return (
    <div
      className={cx(
        primitives['rowWrap'],
        primitives['shrink0'],
        primitives['subCard'],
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
        <span className={cx(primitives['pill'], primitives['metaTag'])}>
          {active.kind === 'localhost'
            ? t('stage.kindPreview')
            : `${t('stage.kindArtifact')} · ${active.kind}`}
        </span>
        <span
          title={revTitle}
          className={cx(primitives['pill'], primitives['tabular'], primitives['metaTag'])}
        >
          {revText}
        </span>
        {active.fileMissing === true ? (
          <span className={cx(primitives['pill'], css['warnBadge'])}>
            {t('stage.previewUnavailable')}
          </span>
        ) : null}
        {active.source === 'refresh' ? (
          <span className={cx(primitives['pill'], primitives['metaTag'])}>
            {t('stage.updated')}
          </span>
        ) : null}
        {active.target.length > 0 ? (
          <code title={active.target} className={css['pathCode']}>
            {active.target}
          </code>
        ) : null}
      </div>

      <div className={cx(primitives['rowWrap'], primitives['shrink0'], css['group'])}>
        {showCodeWrap && onToggleCodeWrap !== undefined ? (
          <button
            type="button"
            aria-pressed={codeWrap}
            title={codeWrap ? t('stage.codeUnwrap') : t('stage.codeWrap')}
            className={cx(pillBtn, css['toggleBtn'])}
            onClick={onToggleCodeWrap}
          >
            {t('stage.wrap')}
          </button>
        ) : null}
        {fallbackCopyText !== null ? (
          <StageCopyButton
            key={active.id}
            idleKey="stage.copy"
            getText={fallbackCopyText}
            t={t}
            className={pillBtn}
          />
        ) : null}
        {active.seq > 0 && knownSeqs.has(active.seq) && jumpSeq !== undefined ? (
          <button type="button" className={pillBtn} onClick={() => jumpSeq(active.seq)}>
            {`#${String(active.seq)}`}
          </button>
        ) : null}
        {canCite ? (
          <button type="button" className={pillBtn} onClick={() => onReferenceArtifact(active)}>
            {t('stage.citeToComposer')}
          </button>
        ) : null}
        {active.target.length > 0 ? (
          <StageCopyButton
            idleKey="stage.copyPath"
            getText={() => active.target}
            t={t}
            className={pillBtn}
          />
        ) : null}
        {canRefresh ? (
          <button type="button" className={pillBtn} onClick={onRefresh}>
            {t('stage.refresh')}
          </button>
        ) : null}
        {safeUrl !== null ? (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(pillBtn, css['actionLink'])}
          >
            {t('stage.openExternal')}
          </a>
        ) : null}
        {active.kind !== 'localhost' ? (
          <a href={downloadHref} download={downloadName} className={cx(pillBtn, css['actionLink'])}>
            {t('stage.download')}
          </a>
        ) : null}
      </div>
    </div>
  )
}
