import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmProjectionSnapshot } from '#protocol'
import type { SwarmLocaleKey } from '#client/domain/locales'
import { resolveMemberDisplayState } from '#client/domain/member-display'
import tokensCss from '#client/primitives/tokens.module.css'
import css from './SwarmSessionSection.module.css'

export interface SwarmSessionSectionProps {
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly t: Translate<SwarmLocaleKey>
  readonly onOpenBoard?: () => void
}

export function SwarmSessionSection({ snapshot, t, onOpenBoard }: SwarmSessionSectionProps) {
  if (snapshot === null) {
    return (
      <section
        className={`${tokensCss['swarmTokens']} ${css['panel']}`}
        aria-label={t('section.title')}
      >
        <header className={css['header']}>
          <h3 className={css['title']}>{t('section.title')}</h3>
        </header>
        <div className={css['empty']}>
          <p className={css['emptyTitle']}>{t('section.emptyTitle')}</p>
          <p className={css['emptyHint']}>{t('section.emptyHint')}</p>
        </div>
      </section>
    )
  }

  const previewMembers = snapshot.members
    .filter((member) => member.role !== 'coordinator' && !member.killed)
    .slice(0, 4)

  return (
    <section
      className={`${tokensCss['swarmTokens']} ${css['panel']}`}
      aria-label={t('section.title')}
    >
      <header className={css['header']}>
        <div className={css['headingGroup']}>
          <h3 className={css['title']}>{t('section.title')}</h3>
          <span className={css['swarmTitle']}>{snapshot.title || snapshot.swarmId}</span>
        </div>
        <output className={css['badge']} data-finished={snapshot.finished ? 'true' : 'false'}>
          <span className={css['dot']} aria-hidden="true" />
          <span>{snapshot.finished ? t('section.finished') : t('section.active')}</span>
        </output>
      </header>

      <dl className={css['counts']}>
        <div className={css['countItem']}>
          <dt className={css['countLabel']}>{t('section.live')}</dt>
          <dd className={css['countValue']}>{snapshot.counts.live}</dd>
        </div>
        <div className={css['countItem']}>
          <dt className={css['countLabel']}>{t('section.working')}</dt>
          <dd className={css['countValue']}>{snapshot.counts.working}</dd>
        </div>
        <div className={css['countItem']}>
          <dt className={css['countLabel']}>{t('section.waiting')}</dt>
          <dd className={css['countValue']}>{snapshot.counts.waiting}</dd>
        </div>
        <div className={css['countItem']}>
          <dt className={css['countLabel']}>{t('section.head')}</dt>
          <dd className={css['countValue']}>{`#${String(snapshot.head)}`}</dd>
        </div>
      </dl>

      {previewMembers.length > 0 ? (
        <ul className={css['members']} aria-label={t('board.tabs.members')}>
          {previewMembers.map((member) => {
            const displayState = resolveMemberDisplayState(member)
            return (
              <li key={member.name} className={css['memberChip']} data-state={displayState}>
                <span className={css['memberDot']} aria-hidden="true" />
                <span className={css['memberName']}>{`@${member.name}`}</span>
                <span className={css['memberState']}>{t(`state.${displayState}`)}</span>
              </li>
            )
          })}
        </ul>
      ) : null}

      {onOpenBoard !== undefined ? (
        <button type="button" className={css['openButton']} onClick={onOpenBoard}>
          {t('section.openBoard')}
        </button>
      ) : null}
    </section>
  )
}
