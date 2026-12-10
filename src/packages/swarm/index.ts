import {
  type CreateCoordinatorSpec,
  type CreatedMemberBinding,
  type CreateMemberSpec,
  type ForkSourceSpec,
  type SwarmAgentAdapter,
  type SwarmTurnDelivery,
} from './lib/adapter.ts'
import { buildSwarmRuntimeScaffold, type SwarmRuntimeScaffold } from './lib/manifest.ts'
import { SwarmOrchestrator } from './lib/orchestrator.ts'
import {
  isQuotaError,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './lib/orchestrator-helpers.ts'
import { ScriptedSwarmAdapter } from './lib/scripted-adapter.ts'
import {
  buildDefaultScenarioSpec,
  buildForkScenarioSpec,
  buildQuotaScenarioSpec,
  buildStallScenarioSpec,
  runScriptedScenario,
} from './lib/scripted-scenarios.ts'
import type {
  RunScriptedScenarioOptions,
  RunScriptedScenarioResult,
  ScenarioForkProbe,
  ScenarioSliceSpec,
  ScenarioSpec,
  ScriptedConversationSnapshot,
  ScriptedMessage,
  ScriptedSwarmAdapterOptions,
} from './lib/scripted-types.ts'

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
