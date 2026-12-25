import type { Board } from '@host/board'
import {
  isNarratorMember,
  resolveEffectiveRole,
  SWARM_PLUGIN_CONFIG_DEFAULTS,
  type SwarmExecutorModelConfig,
  type SwarmPromptVariant,
  type SwarmWorkspaceMode,
} from '@shared'
import {
  assembleSystemPrompt,
  DEFAULT_PROMPT_CAPABILITIES,
  type PromptCapabilities,
} from '@shared/prompts'
import type { WakeLogger } from '@host/wake'
import type { SwarmAgentAdapter, SwarmMemberPrompt, SwarmPromptTarget } from '../adapter.ts'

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
}

export interface EnsureCoordinatorOptions {
  readonly model?: string
  readonly conversationId?: string
  readonly dshSessionId?: string
  readonly isRunning?: boolean
}

export function createDefaultWakeLogger(): WakeLogger {
  return {
    warn: (message: string) => process.stderr.write(`${message}\n`),
    error: (message: string) => process.stderr.write(`${message}\n`),
  }
}

export function resolveOrchestratorLiveConfig(options: SwarmOrchestratorOptions): {
  readonly getDefaultWorkspaceMode: () => SwarmWorkspaceMode
  readonly getMaxLiveWorkers: () => number
} {
  const defaultWorkspaceMode =
    options.defaultWorkspaceMode ?? SWARM_PLUGIN_CONFIG_DEFAULTS.defaultWorkspaceMode
  const maxLiveWorkers = options.maxLiveWorkers ?? SWARM_PLUGIN_CONFIG_DEFAULTS.maxLiveWorkers
  return {
    getDefaultWorkspaceMode: options.getDefaultWorkspaceMode ?? (() => defaultWorkspaceMode),
    getMaxLiveWorkers: options.getMaxLiveWorkers ?? (() => maxLiveWorkers),
  }
}

export function buildOrchestratorBoardOptions(
  options: SwarmOrchestratorOptions,
  workspaceRoot: string,
): {
  readonly dir: string
  readonly workspaceRoot: string
  readonly swarmId?: string
  readonly liveMemberStates?: ReadonlyMap<string, 'idle' | 'running'>
} {
  return {
    dir: options.dir,
    workspaceRoot,
    ...(options.swarmId !== undefined ? { swarmId: options.swarmId } : {}),
    ...(options.liveMemberStates !== undefined
      ? { liveMemberStates: options.liveMemberStates }
      : {}),
  }
}

export function buildOrchestratorPromptCapabilities(
  options: SwarmOrchestratorOptions,
  channelsEnabled: boolean,
  openBoardCommand: string,
): PromptCapabilities {
  return {
    ...DEFAULT_PROMPT_CAPABILITIES,
    ...options.promptCapabilities,
    channels: channelsEnabled,
    openBoard: options.promptCapabilities?.openBoard ?? openBoardCommand.trim().length > 0,
  }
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
