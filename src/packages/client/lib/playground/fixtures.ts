import { DEFAULT_FIXTURE } from './fixtures-default.ts'
import { FORK_FIXTURE } from './fixtures-fork.ts'
import { QUOTA_FIXTURE } from './fixtures-quota.ts'
import { STALL_FIXTURE } from './fixtures-stall.ts'
import type { PreviewScenarioId, SwarmScenarioFixture } from './fixtures-types.ts'

export type { PreviewScenarioId, SwarmScenarioFixture }

export const SWARM_SCENARIO_FIXTURES: Readonly<Record<PreviewScenarioId, SwarmScenarioFixture>> = {
  default: DEFAULT_FIXTURE,
  fork: FORK_FIXTURE,
  quota: QUOTA_FIXTURE,
  stall: STALL_FIXTURE,
}
