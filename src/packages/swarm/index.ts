import {
  type CreateCoordinatorSpec,
  type CreatedMemberBinding,
  type CreateMemberSpec,
  type ForkSourceSpec,
  type SwarmAgentAdapter,
  type SwarmTurnDelivery,
} from './lib/adapter.ts'
import { buildSwarmRuntimeScaffold, type SwarmRuntimeScaffold } from './lib/manifest.ts'
import {
  isQuotaError,
  SwarmOrchestrator,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './lib/orchestrator.ts'
import {
  buildDefaultScenarioSpec,
  buildForkScenarioSpec,
  buildQuotaScenarioSpec,
  buildStallScenarioSpec,
  runScriptedScenario,
  ScriptedSwarmAdapter,
  type RunScriptedScenarioOptions,
  type RunScriptedScenarioResult,
  type ScenarioForkProbe,
  type ScenarioSliceSpec,
  type ScenarioSpec,
  type ScriptedConversationSnapshot,
  type ScriptedMessage,
  type ScriptedSwarmAdapterOptions,
} from './lib/scripted-adapter.ts'

export {
  buildDefaultScenarioSpec,
  buildForkScenarioSpec,
  buildQuotaScenarioSpec,
  buildStallScenarioSpec,
  isQuotaError,
  runScriptedScenario,
  ScriptedSwarmAdapter,
  SwarmOrchestrator,
}

export type {
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  EnsureCoordinatorOptions,
  ForkSourceSpec,
  RunScriptedScenarioOptions,
  RunScriptedScenarioResult,
  ScenarioForkProbe,
  ScenarioSliceSpec,
  ScenarioSpec,
  ScriptedConversationSnapshot,
  ScriptedMessage,
  ScriptedSwarmAdapterOptions,
  SwarmAgentAdapter,
  SwarmOrchestratorOptions,
  SwarmRuntimeScaffold,
  SwarmTurnDelivery,
}

export function createSwarmRuntimeScaffold(): SwarmRuntimeScaffold {
  return buildSwarmRuntimeScaffold()
}
