import type { TurnProcessOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { SwarmTurnPhaseMetadata } from '@client/domain/swarm-surface-state'
import { ChevronIcon } from '@client/components/SwarmIcons'
import { cx } from '@client/components/class-names'
import primitives from '@client/components/primitives.module.css'
import tokensCss from '@client/components/tokens.module.css'
import css from './SwarmTurnProcessView.module.css'
import {
  formatTurnDurationParts,
  resolveTurnProcessPresentation,
  type TurnProcessStatusKind,
} from './turn-process-presentation.ts'

export interface SwarmTurnProcessLocation {
  readonly kind: string
  readonly turn?: {
    readonly status: 'open' | 'closed' | 'unknown'
    readonly start?: { readonly time: number } | undefined
    readonly end?:
      | {
          readonly time: number
          readonly data: { readonly reason: { readonly kind: string } }
        }
      | undefined
  }
}

export interface SwarmTurnProcessViewProps {
  readonly node: {
    readonly data: { readonly turn: number }
    readonly location: SwarmTurnProcessLocation
  }
  readonly turnProcess: TurnProcessOwnerProps | undefined
  readonly turnSwarm?: SwarmTurnPhaseMetadata | undefined
  readonly t: Translate<SwarmLocaleKey>
}

interface TurnProcessCopyKeys {
  readonly bare: SwarmLocaleKey
  readonly timed: SwarmLocaleKey
}

const TURN_PROCESS_COPY_KEYS: Readonly<Record<TurnProcessStatusKind, TurnProcessCopyKeys>> = {
  stopped: { bare: 'chat.turnProcess.stopped', timed: 'chat.turnProcess.stopped' },
  failed: { bare: 'chat.turnProcess.failed', timed: 'chat.turnProcess.failed' },
  coordinated: { bare: 'chat.turnProcess.coordinated', timed: 'chat.turnProcess.coordinatedIn' },
  completed: { bare: 'chat.turnProcess.completed', timed: 'chat.turnProcess.completedIn' },
}

export function SwarmTurnProcessView({
  node,
  turnProcess,
  turnSwarm,
  t,
}: SwarmTurnProcessViewProps) {
  if (turnProcess === undefined) return null

  const turn =
    node.location.kind === 'turn' || node.location.kind === 'step' ? node.location.turn : undefined
  if (turn?.status !== 'closed') return null

  const reason = turn.end?.data.reason.kind
  const presentation = resolveTurnProcessPresentation(turnSwarm, reason)
  const open = !turnProcess.foldable || turnProcess.open
  const canCollapse = turnProcess.foldable && turnProcess.hasContent && !presentation.alwaysOpen

  const elapsedMs =
    turn.start !== undefined && turn.end !== undefined
      ? Math.max(1_000, turn.end.time - turn.start.time)
      : undefined
  const durationParts =
    elapsedMs !== undefined && !presentation.alwaysOpen
      ? formatTurnDurationParts(elapsedMs, {
          hour: t('chat.duration.hourUnit'),
          minute: t('chat.duration.minuteUnit'),
          second: t('chat.duration.secondUnit'),
        })
      : undefined

  const copyKeys = TURN_PROCESS_COPY_KEYS[presentation.statusKind]
  const label = t(durationParts !== undefined ? copyKeys.timed : copyKeys.bare)
  const announcement = t(copyKeys.bare)

  return (
    <>
      <output className={primitives['srOnly']} aria-live="polite" aria-atomic="true">
        {announcement}
      </output>
      <button
        type="button"
        className={cx(
          tokensCss['swarmTokens'],
          primitives['row'],
          primitives['minW0'],
          primitives['focusRing'],
          css['root'],
        )}
        data-mode={presentation.mode}
        data-open={open ? '' : undefined}
        data-turn-process={node.data.turn}
        disabled={!canCollapse}
        aria-expanded={turnProcess.hasContent ? open : undefined}
        onClick={(event) => {
          event.currentTarget.focus()
          turnProcess.setOpen(!open)
        }}
      >
        <span className={cx(primitives['minW0'], primitives['ellipsis'], css['label'])}>
          {label}
          {durationParts?.map((part, partOffset) => (
            <span
              key={`${part.numeric ? 'n' : 't'}-${part.text}-${String(partOffset)}`}
              className={part.numeric ? cx(primitives['mono'], primitives['tabular']) : undefined}
            >
              {part.text}
            </span>
          ))}
        </span>
        {canCollapse ? (
          <ChevronIcon
            open={open}
            direction="down"
            className={cx(primitives['shrink0'], css['chevron'])}
          />
        ) : null}
      </button>
    </>
  )
}
