import type {
  CapturedForkCursor,
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  ForkBoundaryResult,
  ForkSourceSpec,
  ForkSourceState,
  PreparedForkSnapshot,
  SwarmAgentAdapter,
  SwarmTurnDelivery,
} from './adapter.ts'
import {
  isQuotaError,
  type EnsureCoordinatorOptions,
  type SwarmOrchestratorOptions,
} from './orchestrator/helpers.ts'
import { SwarmAddCodedError } from './orchestrator/add-preflight.ts'
import { SwarmOrchestrator } from './orchestrator/orchestrator.ts'

export { isQuotaError, SwarmAddCodedError, SwarmOrchestrator }

export type {
  CapturedForkCursor,
  CreateCoordinatorSpec,
  CreatedMemberBinding,
  CreateMemberSpec,
  EnsureCoordinatorOptions,
  ForkBoundaryResult,
  ForkSourceSpec,
  ForkSourceState,
  PreparedForkSnapshot,
  SwarmAgentAdapter,
  SwarmOrchestratorOptions,
  SwarmTurnDelivery,
}
