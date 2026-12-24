import type {
  BoardEventRecord,
  DecoratedBoardMessage,
  PostDeliveryDetail,
  SwarmGraphSnapshot,
  SwarmOverviewView,
  SwarmProjectionSnapshot,
  TaskBoardSnapshot,
} from '@shared'

export type PreviewScenarioId = 'default' | 'fork' | 'quota' | 'stall' | 'atelier' | 'plan-c'

export interface SwarmScenarioFixture {
  readonly id: PreviewScenarioId
  readonly snapshot: SwarmProjectionSnapshot
  readonly messages: readonly DecoratedBoardMessage[]
  readonly graph: SwarmGraphSnapshot
  readonly overview: SwarmOverviewView | null
  readonly tasks?: TaskBoardSnapshot
  readonly deliveryBySeq?: Readonly<Record<number, PostDeliveryDetail>>
  readonly events?: readonly BoardEventRecord[]
}
