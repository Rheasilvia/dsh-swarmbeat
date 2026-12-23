import type {
  DecoratedBoardMessage,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
} from '@shared'

export type PreviewScenarioId = 'default' | 'fork' | 'quota' | 'stall' | 'atelier' | 'plan-c'

export interface SwarmScenarioFixture {
  readonly id: PreviewScenarioId
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview: SwarmOverviewView | null
}
