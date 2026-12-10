import { buildWakeEngineDescriptor, type WakeEngineDescriptor } from './lib/descriptor.ts'
import {
  WakeEngine,
  type ParkResult,
  type SettleTurnResult,
  type StopCheckResult,
  type WakeDelivery,
  type WakeEngineOptions,
  type WakeLogger,
} from './lib/wake-engine.ts'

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
