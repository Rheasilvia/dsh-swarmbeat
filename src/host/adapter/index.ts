import type { ForkBoundaryResult } from '@host/swarm'
import {
  normalizeCompletedTurnForkPrefix as normalizeForkPrefix,
  type NormalizedForkPrefix,
  type NormalizeForkPrefixInput,
} from './fork/tail-normalization.ts'
import { DEFAULT_FORK_VALIDATION_COMPAT } from './spawn-strategies.ts'

export { DshAgentAdapter, type DshAgentAdapterOptions } from './adapter.ts'
export { buildSessionHeaderFallback, checkSessionLogFallback } from '../dsh-compat.ts'
export {
  createDefaultDshSpawnStrategies,
  type DshMemberSpawnStrategy,
  type DshSpawnContext,
} from './spawn-strategies.ts'
export type { NormalizedForkPrefix, NormalizeForkPrefixInput }

export function normalizeCompletedTurnForkPrefix(
  input: NormalizeForkPrefixInput,
): ForkBoundaryResult<NormalizedForkPrefix> {
  return normalizeForkPrefix(input, DEFAULT_FORK_VALIDATION_COMPAT)
}
