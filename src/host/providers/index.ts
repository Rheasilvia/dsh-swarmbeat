import { createDshProviderToolkit, type DshRuntimeProvider } from '@host/adapter'
import {
  createDsh03RuntimeProviderWithToolkit,
  createProviderPlugin as createDsh03ProviderPlugin,
} from './dsh-03.ts'
import {
  createDsh04RuntimeProviderWithToolkit,
  createProviderPlugin as createDsh04ProviderPlugin,
} from './dsh-04.ts'

export function createDsh03RuntimeProvider(): DshRuntimeProvider {
  return createDsh03RuntimeProviderWithToolkit(createDshProviderToolkit())
}

export function createDsh03RuntimeProviderPlugin() {
  return createDsh03ProviderPlugin(createDshProviderToolkit())
}

export function createDsh04RuntimeProvider(): DshRuntimeProvider {
  return createDsh04RuntimeProviderWithToolkit(createDshProviderToolkit())
}

export function createDsh04RuntimeProviderPlugin() {
  return createDsh04ProviderPlugin(createDshProviderToolkit())
}
