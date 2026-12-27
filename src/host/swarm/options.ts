import type { Board } from '@host/board'
import type { BoardFormatPolicy } from '@host/persistence'
import {
  isNarratorMember,
  resolveEffectiveRole,
  type SwarmExecutorModelConfig,
  type SwarmPromptVariant,
  type SwarmWorkspaceMode,
} from '@shared'
import { assembleSystemPrompt, type PromptCapabilities } from '@host/agent'
import type { WakeLogger } from '@host/wake'
import type { SwarmAgentAdapter, SwarmMemberPrompt, SwarmPromptTarget } from './adapter.ts'

export interface SwarmOrchestratorOptions {
  readonly dir: string
  readonly swarmId?: string
  readonly workspaceRoot?: string
  readonly defaultWorkspaceMode?: SwarmWorkspaceMode
  readonly maxLiveWorkers?: number
  readonly getDefaultWorkspaceMode?: () => SwarmWorkspaceMode
  readonly getMaxLiveWorkers?: () => number
  readonly getExecutorModelConfig?: () => SwarmExecutorModelConfig
  readonly monitorIntervalMs?: number
  readonly coordinatorCoalesceMs?: number
  readonly stageWatchDebounceMs?: number
  readonly openBoardCommand?: string
  readonly channels?: boolean
  readonly variant?: SwarmPromptVariant
  readonly promptCapabilities?: Partial<PromptCapabilities>
  readonly logger?: WakeLogger
  readonly adapter: SwarmAgentAdapter
  readonly liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>
  readonly formatPolicy?: BoardFormatPolicy
  readonly onMigrationInvalidated?: (dir: string) => void
}

export interface EnsureCoordinatorOptions {
  readonly model?: string
  readonly conversationId?: string
  readonly dshSessionId?: string
  readonly isRunning?: boolean
}

export function buildMemberPromptAssembly(params: {
  readonly board: Board
  readonly variant: SwarmPromptVariant
  readonly capabilities: PromptCapabilities
  readonly target: SwarmPromptTarget
}): SwarmMemberPrompt {
  const { board, variant, capabilities, target } = params
  const narrator = isNarratorMember({ name: target.name, role: target.role })
  const overviewFile = narrator ? board.viewFile : undefined
  const isWorkerOrVerifier =
    resolveEffectiveRole({ name: target.name, role: target.role }) === 'worker'
  const channels = isWorkerOrVerifier ? target.channels : undefined
  const homeChannel =
    isWorkerOrVerifier && target.homeChannel !== undefined
      ? target.homeChannel
      : isWorkerOrVerifier && target.name !== 'coordinator'
        ? board.homeChannelOf(target.name)
        : undefined
  const resolvedMonitorMode =
    board.monitorModeExplicit && board.monitorMode !== undefined ? board.monitorMode : undefined
  const assembled = assembleSystemPrompt({
    role: target.role,
    ...(target.duty !== undefined ? { duty: target.duty } : {}),
    ...(target.confinement !== undefined ? { confinement: target.confinement } : {}),
    name: target.name,
    variant,
    capabilities:
      resolvedMonitorMode !== undefined
        ? { ...capabilities, monitorMode: resolvedMonitorMode }
        : capabilities,
    workspace: target.workspace,
    ...(overviewFile !== undefined ? { overviewFile } : {}),
    ...(channels !== undefined ? { channels } : {}),
    ...(homeChannel !== undefined ? { homeChannel } : {}),
  })
  return {
    fullText: assembled.fullText,
    sections: assembled.sections,
    ...(overviewFile !== undefined ? { overviewFile } : {}),
  }
}
