import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { UserTextNodeProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
  Translate,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SwarmMemberView } from '#protocol'
import type { SWARM_LOCALE_NAMESPACE, SwarmLocaleKey } from '#client/domain/locales'
import type { BoardSyncStore, SwarmBoardViewTab } from '#client/state/board-sync-types'
import type { UiPreferencesStore } from '#client/state/ui-preferences-store'
import type { SWARM_RUN_NODE_KIND } from './swarm-run-definition.ts'
import type { SWARM_COMMAND_RULE_ID, SWARM_LEGACY_WAKE_RULE_ID } from './user-text-rules.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'agy-swarm': SwarmLocaleKey
  }
  interface GlobalStandardProps {
    useSessions: <R>(selector: (state: SessionListState) => R) => R
  }
  interface SessionStandardProps {
    sessionId: string
  }
  interface SlotMap {
    'tool.call.toolview': {
      kind: 'keyed'
      scope: 'session'
      owner: {
        readonly phase: 'preparing' | 'start' | 'result'
        readonly toolName: string
        readonly block: {
          readonly argsRaw?: string
          readonly call?: { readonly argsRaw?: string }
          readonly kind?: string
          readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
          readonly error?: { readonly name?: string; readonly code?: string }
          readonly isError?: boolean
        }
      }
    }
  }
}

export const SWARM_TAB_PROVIDER_ID = 'dsh-agy-swarm'
export const SWARM_RESOURCE_PREFIX = 'dsh-resource://agy-swarm/session/'
export const SWARM_TOOL_VIEWS = ['swarm', 'post_message', 'read_board', 'swarm_wait'] as const

export interface OpenSwarmBoardHandler {
  openBoard: (sessionId: string) => void
}

export interface OpenSwarmDockHandlers {
  openBoard: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

export interface OpenSwarmRunHandlers {
  openBoard: (swarmId: string) => void
  openGraph: (swarmId: string) => void
  openWorkerChat: (member: SwarmMemberView) => void
}

export type SwarmSessionSectionSlotProps = PropsRuntime<'conversation.session.panel.section'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

export type SwarmSessionActionsSlotProps =
  PropsRuntime<'conversation.session.panel.section.actions'> &
    PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export type SwarmDockSlotProps = PropsRuntime<'conversation.input.dock'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmDockHandlers>

export type SwarmRunSlotProps = PropsRuntime<'conversation.chat.node', typeof SWARM_RUN_NODE_KIND> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmRunHandlers>

export type SwarmCommandPillSlotProps = UserTextNodeProps<typeof SWARM_COMMAND_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

export type SwarmLegacyWakeSlotProps = UserTextNodeProps<typeof SWARM_LEGACY_WAKE_RULE_ID> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

export type SwarmTurnTriggerSlotProps = PropsRuntime<'conversation.chat.node', 'turn-trigger'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE> &
  InjectFace<OpenSwarmBoardHandler>

export type SwarmSidebarTabSlotProps = PropsRuntime<'sidebar.right.pane.tab'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export type SwarmCommandSlotProps = PropsRuntime<'conversation.chat.commandview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export type SwarmToolSlotProps = PropsRuntime<'tool.call.toolview'> &
  PropsLocale<typeof SWARM_LOCALE_NAMESPACE>

export interface SwarmClientRegistryDeps {
  readonly ctx: ClientContext
  readonly syncStore: BoardSyncStore
  readonly uiPrefsStore: UiPreferencesStore
  readonly t: Translate<SwarmLocaleKey>
  readonly openSwarmBoard: (swarmId: string, tab?: SwarmBoardViewTab) => void
  readonly openWorkerChat: (member: SwarmMemberView) => void
  readonly injectOpenBoard: () => OpenSwarmBoardHandler
  readonly setSidebarOpener: (opener: ((address: string) => void) | null) => void
}
