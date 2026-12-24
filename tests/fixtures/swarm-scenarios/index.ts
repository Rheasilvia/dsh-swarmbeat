import { ATELIER_FIXTURE } from './atelier.ts'
import { DEFAULT_FIXTURE } from './default.ts'
import { FORK_FIXTURE } from './fork.ts'
import { PLAN_C_FIXTURE } from './plan-c.ts'
import { QUOTA_FIXTURE } from './quota.ts'
import { STALL_FIXTURE } from './stall.ts'
import type { PreviewScenarioId, SwarmScenarioFixture } from './types.ts'

export type { PreviewScenarioId, SwarmScenarioFixture }

export const SWARM_SCENARIO_FIXTURES: Readonly<Record<PreviewScenarioId, SwarmScenarioFixture>> = {
  default: DEFAULT_FIXTURE,
  fork: FORK_FIXTURE,
  quota: QUOTA_FIXTURE,
  stall: STALL_FIXTURE,
  atelier: ATELIER_FIXTURE,
  'plan-c': PLAN_C_FIXTURE,
}
