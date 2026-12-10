import { buildWakeEngineDescriptor, type WakeEngineDescriptor } from './lib/descriptor.ts'
import { WakeEngine } from './lib/wake-engine.ts'
import type {
  ParkResult,
  SettleTurnResult,
  StopCheckResult,
  WakeDelivery,
  WakeEngineOptions,
  WakeLogger,
} from './lib/wake-types.ts'

export { WakeEngine }
export type {
  ParkResult,
  SettleTurnResult,
  StopCheckResult,
  WakeDelivery,
  WakeEngineDescriptor,
  WakeEngineOptions,
  WakeLogger,
}

export function describeWakeEngine(): WakeEngineDescriptor {
  return buildWakeEngineDescriptor()
}
