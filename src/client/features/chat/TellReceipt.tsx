import { parseTellCommandInput, type SwarmProjectionSnapshot, type SwarmMemberView } from '@shared'
import { cx } from '@client/components/cx'
import primitives from '@client/components/primitives.module.css'
import tokens from '@client/components/tokens.module.css'
import type { SwarmCommandCardProps } from './SwarmChatCards.tsx'
import { parseSentTell, tellRecipient } from './tell.ts'
import css from './TellReceipt.module.css'

interface TellReceiptProps extends SwarmCommandCardProps {
  readonly sessionId: string
  readonly snapshot: SwarmProjectionSnapshot | null
  readonly onOpen: (member: SwarmMemberView) => void
}

export function TellReceipt({
  node: { args, outcome },
  t,
  onOpen,
  sessionId,
  snapshot,
}: TellReceiptProps) {
  const sent = outcome?.kind === 'success' ? parseSentTell(args, outcome.text) : null
  const input = sent ?? parseTellCommandInput(args ?? '')
  const target = '@' + (input?.target ?? '')
  const member = sent && tellRecipient(snapshot, sessionId, sent.target)
  return (
    <div className={cx(tokens['swarmTokens'], primitives['rowWrap'], css['receipt'])}>
      {input ? (
        <>
          <span>{t('chat.tellYou')}</span>
          <span aria-hidden="true">→</span>
          {member ? (
            <button
              type="button"
              className={cx(primitives['focusRing'], css['recipient'])}
              aria-label={t('chat.tellOpen', { target })}
              onClick={() => onOpen(member)}
            >
              {target}
            </button>
          ) : (
            <span>{target}</span>
          )}
          <bdi>{input.message}</bdi>
        </>
      ) : (
        <span>{('/tell ' + (args ?? '')).trim()}</span>
      )}
      {sent ? (
        <span className={cx(primitives['tabular'], css['sent'])}>
          <span aria-hidden="true">✓ </span>
          <span className={primitives['srOnly']}>{t('chat.tellSent')} </span>
          <span>#{sent.seq}</span>
        </span>
      ) : outcome?.kind === 'error' ? (
        <span className={css['error']}>
          <span>{t('chat.tellFailed')}</span> <span>{outcome.text}</span>
        </span>
      ) : (
        <span>
          {outcome === null ? t('chat.tellSending') : (outcome.text ?? t('chat.tellSent'))}
        </span>
      )}
    </div>
  )
}
