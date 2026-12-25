import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DecoratedBoardMessage, SwarmMemberView, SwarmProjectionSnapshot } from '@shared'
import type { SwarmLocaleKey } from '@client/domain/locales'
import {
  canOpenWorkerChat,
  resolveMemberDisplayRole,
  resolveMemberDisplayState,
} from '@client/domain/member-display'
import { MemberAvatar } from '@client/components/MemberAvatar'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import css from './SwarmMembersPane.module.css'

export interface SwarmMembersPaneProps {
  readonly snapshot: SwarmProjectionSnapshot
  readonly latestPostByAgent: ReadonlyMap<string, DecoratedBoardMessage>
  readonly onOpenWorkerChat?: ((member: SwarmMemberView) => void) | undefined
  readonly t: Translate<SwarmLocaleKey>
}

export function SwarmMembersPane({
  snapshot,
  latestPostByAgent,
  onOpenWorkerChat,
  t,
}: SwarmMembersPaneProps) {
  if (snapshot.members.length === 0) {
    return <div className={primitives['emptyBox']}>{t('members.empty')}</div>
  }

  const groups = [
    {
      key: 'active',
      label: t('members.activeGroup'),
      items: snapshot.members.filter((member) => !member.killed && member.retired !== true),
    },
    {
      key: 'retired',
      label: t('members.retiredGroup'),
      items: snapshot.members.filter((member) => !member.killed && member.retired === true),
    },
    {
      key: 'terminated',
      label: t('members.terminatedGroup'),
      items: snapshot.members.filter((member) => member.killed),
    },
  ] as const

  return (
    <div className={cx(primitives['col'], primitives['minW0'], css['membersStack'])}>
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <section
            key={group.key}
            className={cx(primitives['col'], primitives['minW0'], css['membersGroup'])}
            aria-label={group.label}
          >
            <h3 className={css['sectionHeading']}>{group.label}</h3>
            <div className={cx(primitives['col'], primitives['minW0'], css['membersList'])}>
              {group.items.map((member) => {
                const canOpenChat = onOpenWorkerChat !== undefined && canOpenWorkerChat(member)
                const displayRole = resolveMemberDisplayRole(member)
                const badgeState = resolveMemberDisplayState(member)
                const latestMemberPost = latestPostByAgent.get(member.name.toLowerCase())
                return (
                  <div
                    key={member.name}
                    className={cx(primitives['col'], primitives['minW0'], css['memberRow'])}
                    data-killed={member.killed ? 'true' : undefined}
                    data-retired={member.retired === true ? 'true' : undefined}
                  >
                    <div className={cx(primitives['rowWrap'], css['memberPrimary'])}>
                      <MemberAvatar
                        memberRole={displayRole}
                        name={member.name}
                        size={24}
                        killed={member.killed}
                      />
                      {canOpenChat ? (
                        <button
                          type="button"
                          className={cx(
                            primitives['inlineRow'],
                            primitives['mono'],
                            primitives['focusRing'],
                            css['memberLink'],
                          )}
                          onClick={() => onOpenWorkerChat(member)}
                        >
                          {`@${member.name}`}
                        </button>
                      ) : (
                        <span className={cx(primitives['mono'], css['memberStaticName'])}>
                          {`@${member.name}`}
                        </span>
                      )}
                      <span className={cx(primitives['pill'], css['rolePill'])}>
                        {t(`role.${displayRole}`)}
                      </span>
                      {member.confinement === 'unverified' ? (
                        <span className={cx(primitives['pill'], css['warnTag'])}>
                          {t('members.confinementUnverified')}
                        </span>
                      ) : null}
                      {member.legacy_role_origin === 'verifier' && member.duty === undefined ? (
                        <span className={cx(primitives['pill'], css['metaTag'])}>
                          {t('members.legacyVerifier')}
                        </span>
                      ) : null}
                      <span
                        className={cx(primitives['pill'], css['statePill'])}
                        data-state={badgeState}
                      >
                        {t(`state.${badgeState}`)}
                      </span>
                      {member.fork_of !== null ? (
                        <span className={cx(primitives['pill'], css['metaTag'])}>
                          {`${t('members.forkOf')} @${member.fork_of}`}
                        </span>
                      ) : null}
                    </div>
                    {member.confinement === 'unverified' ? (
                      <p className={css['unverifiedNotice']}>{t('members.unverifiedHint')}</p>
                    ) : null}
                    <div
                      className={cx(
                        primitives['rowWrap'],
                        primitives['tabular'],
                        css['memberFacts'],
                      )}
                    >
                      <span>{`${t('members.model')}: ${member.model || '—'}`}</span>
                      <span>{`${t('members.workspace')}: ${member.workspace?.kind ?? 'inherit'}`}</span>
                      <span>{`${t('members.read')}: #${String(member.read)}`}</span>
                      <span>{`${t('members.lastPost')}: ${member.last_post || '—'}`}</span>
                    </div>
                    {latestMemberPost !== undefined ? (
                      <p className={cx(primitives['ellipsis'], css['memberPreview'])}>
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
