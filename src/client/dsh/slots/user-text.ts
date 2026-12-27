import type {
  UserTextNodeProps,
  UserTextRule,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, type ReactNode } from 'react'
import { SWARM_DISPLAY_COMMANDS, type SwarmDisplayCommand } from '@shared'
import { isStrictLegacyBoardWakeEnvelope } from '@client/domain/messages'
import type { SWARM_LOCALE_NAMESPACE } from '@client/domain/locales'
import { SwarmCommandPill } from '@client/features/chat/SwarmCommandPill'
import { SwarmHistoricalCommandRow } from '@client/features/chat/SwarmHistoricalCommandRow'
import { SwarmLegacyWakeBubble } from '@client/features/chat/SwarmLegacyWakeBubble'
import {
  isValidBoardId,
  useHistoricalBeatBoardId,
  type SWARM_HISTORICAL_COMMAND_NODE_KIND,
} from '@client/dsh/bridges/commands'
import { useLiveSwarmSnapshot, type SwarmLiveStore } from '@client/dsh/bridges/live'
import { isRecord, readSwarmProjection } from '@client/dsh/bridges/projection'
import type { SessionsHolder } from '@client/dsh/bridges/usage'
import {
  readOptionalLocaleString,
  withSlotErrorBoundary,
  type OpenSwarmBoardHandler,
} from './registry.ts'

export const SWARM_COMMAND_RULE_ID = 'agy-swarm-command' as const
export const SWARM_LEGACY_WAKE_RULE_ID = 'agy-swarm-board-wake' as const
const SWARM_LEGACY_COMMAND = 'agy-swarm' as const

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'agy-swarm-command': {
      readonly name: SwarmDisplayCommand
    }
    'agy-swarm-board-wake': {
      readonly kind: 'board-wake'
    }
  }
}

export const swarmCommandUserTextRule: UserTextRule<typeof SWARM_COMMAND_RULE_ID> = {
  id: SWARM_COMMAND_RULE_ID,
  order: 15,
  match(text, from) {
    const trimmedStart = text.search(/\S/u)
    if (trimmedStart < 0 || from > trimmedStart) return undefined
    const name = SWARM_DISPLAY_COMMANDS.find((command) =>
      text.startsWith(`/${command}`, trimmedStart),
    )
    if (name === undefined) return undefined
    const end = trimmedStart + name.length + 1
    if (end < text.length && !/\s/u.test(text.slice(end, end + 1))) return undefined
    return {
      id: SWARM_COMMAND_RULE_ID,
      start: trimmedStart,
      end,
      data: { name },
    }
  },
}

export const swarmLegacyWakeUserTextRule: UserTextRule<typeof SWARM_LEGACY_WAKE_RULE_ID> = {
  id: SWARM_LEGACY_WAKE_RULE_ID,
  order: 10,
  match(text, from) {
    if (from !== 0 || !isStrictLegacyBoardWakeEnvelope(text)) return undefined
    return {
      id: SWARM_LEGACY_WAKE_RULE_ID,
      start: 0,
      end: text.length,
      data: { kind: 'board-wake' },
    }
  },
}

type SwarmCommandPillSlotProps = UserTextNodeProps<typeof SWARM_COMMAND_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmLegacyWakeSlotProps = UserTextNodeProps<typeof SWARM_LEGACY_WAKE_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

type SwarmHistoricalCommandSlotProps = PropsRuntime<
  'conversation.chat.node',
  typeof SWARM_HISTORICAL_COMMAND_NODE_KIND
> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

export function renderTurnTriggerPlainFallback(props: unknown): ReactNode {
  const fallbackTitle =
    readOptionalLocaleString(props, 'slot.errorFallback') ?? 'Swarm view failed to render'
  let plainText = ''
  try {
    if (isRecord(props)) {
      const node = props['node']
      const data = isRecord(node) ? node['data'] : undefined
      const content = isRecord(data) ? data['content'] : undefined
      if (Array.isArray(content)) {
        const parts: string[] = []
        for (const item of content) {
          if (isRecord(item) && item['type'] === 'text' && typeof item['text'] === 'string') {
            parts.push(item['text'])
          }
        }
        plainText = parts.join('\n')
      }
    }
  } catch {
    plainText = ''
  }

  return createElement(
    'section',
    { 'aria-label': fallbackTitle },
    createElement('div', null, fallbackTitle),
    plainText.length > 0 ? createElement('pre', null, plainText) : null,
  )
}

export function createCommandPillSlot(liveStore: SwarmLiveStore) {
  return withSlotErrorBoundary(
    function SwarmCommandPillSlot({
      sessionId,
      node,
      raw,
      interactive,
      useSessions,
      openBoard,
      t,
    }: SwarmCommandPillSlotProps) {
      const isLegacyAgySwarm =
        node?.data?.name === SWARM_LEGACY_COMMAND || raw.trim() === `/${SWARM_LEGACY_COMMAND}`
      const legacySnapshot = useSessions((state) =>
        readSwarmProjection(state.projectionsBySession, sessionId),
      )
      const liveSnapshot = useLiveSwarmSnapshot(
        liveStore,
        sessionId,
        useSessions,
        !isLegacyAgySwarm || legacySnapshot === null,
      )
      const candidateBoardId = isLegacyAgySwarm
        ? (legacySnapshot?.swarmId ?? liveSnapshot?.swarmId ?? null)
        : (liveSnapshot?.swarmId ?? null)
      const targetBoardId = isValidBoardId(candidateBoardId) ? candidateBoardId : null
      return createElement(SwarmCommandPill, {
        raw,
        interactive,
        t,
        ...(targetBoardId !== null ? { onOpenBoard: () => openBoard(targetBoardId) } : {}),
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.raw] },
  )
}

export function createHistoricalCommandSlot(sessionsHolder: SessionsHolder) {
  return withSlotErrorBoundary(
    function SwarmHistoricalCommandSlot({
      sessionId,
      node,
      useSessions,
      openBoard,
      t,
    }: SwarmHistoricalCommandSlotProps) {
      const verifiedBoardId = useHistoricalBeatBoardId(
        sessionsHolder,
        sessionId,
        node.data,
        useSessions,
      )
      if (verifiedBoardId === null) return null
      return createElement(SwarmHistoricalCommandRow, {
        raw: `/${node.data.name}`,
        t,
        onOpenBoard: () => openBoard(verifiedBoardId),
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.node] },
  )
}

export function createLegacyWakeSlot(liveStore: SwarmLiveStore) {
  return withSlotErrorBoundary(
    function SwarmLegacyWakeSlot({
      sessionId,
      raw,
      interactive,
      useSessions,
      openBoard,
      t,
    }: SwarmLegacyWakeSlotProps) {
      const snapshot = useLiveSwarmSnapshot(liveStore, sessionId, useSessions)
      const targetBoardId =
        snapshot !== null && isValidBoardId(snapshot.swarmId) ? snapshot.swarmId : null
      return createElement(SwarmLegacyWakeBubble, {
        raw,
        interactive,
        t,
        ...(targetBoardId !== null ? { onOpenBoard: () => openBoard(targetBoardId) } : {}),
      })
    },
    { getResetKeys: (props) => [props.sessionId, props.raw] },
  )
}
