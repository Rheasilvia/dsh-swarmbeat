import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  canOpenWorkerChat,
  resolveMemberDisplayRole,
  resolveMemberDisplayState,
} from '@client/domain/member-display'
import { useBoardActions, useBoardState } from './BoardViewContext.tsx'
import css from './SwarmMembersPane.module.css'

export interface SwarmMembersPaneProps {
  readonly t: Translate<SwarmLocaleKey>
}

export function SwarmMembersPane({ t }: SwarmMembersPaneProps) {
  const { snapshot, latestPostByAgent } = useBoardState()
  const { onOpenWorkerChat } = useBoardActions()

  if (snapshot.members.length === 0) {
    return <div className={css['emptyBox']}>{t('members.empty')}</div>
  }

  const groups = [
    {
      key: 'active',
      label: t('members.activeGroup'),
      items: snapshot.members.filter((member) => !member.killed),
    },
    {
      key: 'terminated',
      label: t('members.terminatedGroup'),
      items: snapshot.members.filter((member) => member.killed),
    },
  ] as const

  return (
    <div className={css['membersStack']}>
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <section key={group.key} className={css['membersGroup']} aria-label={group.label}>
            <h3 className={css['sectionHeading']}>{group.label}</h3>
            <div className={css['membersList']}>
              {group.items.map((member) => {
                const canOpenChat = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
                const badgeState = resolveMemberDisplayState(member)
                const latestMemberPost = latestPostByAgent.get(member.name.toLowerCase())
                return (
                  <div
                    key={member.name}
                    className={css['memberRow']}
                    data-killed={member.killed ? 'true' : undefined}
                  >
                    <div className={css['memberPrimary']}>
                      {canOpenChat ? (
                        <button
                          type="button"
                          className={css['memberLink']}
                          onClick={() => onOpenWorkerChat(member)}
                        >
                          {`@${member.name}`}
                        </button>
                      ) : (
                        <span className={css['memberStaticName']}>{`@${member.name}`}</span>
                      )}
                      <span className={css['rolePill']}>{resolveMemberDisplayRole(member)}</span>
                      <span className={css['statePill']} data-state={badgeState}>
                        {t(`state.${badgeState}`)}
                      </span>
                      {member.fork_of !== null ? (
                        <span className={css['metaTag']}>
                          {`${t('members.forkOf')} @${member.fork_of}`}
                        </span>
                      ) : null}
                    </div>
                    <div className={css['memberFacts']}>
                      <span>{`${t('members.model')}: ${member.model || '—'}`}</span>
                      <span>{`${t('members.workspace')}: ${member.workspace?.kind ?? 'inherit'}`}</span>
                      <span>{`${t('members.read')}: #${String(member.read)}`}</span>
                      <span>{`${t('members.lastPost')}: ${member.last_post || '—'}`}</span>
                    </div>
                    {latestMemberPost !== undefined ? (
                      <p className={css['memberPreview']}>
                        {`#${String(latestMemberPost.seq)} ${latestMemberPost.text.replace(/\s+/gu, ' ').trim()}`}
                      </p>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </section>
        ),
      )}
    </div>
  )
}
