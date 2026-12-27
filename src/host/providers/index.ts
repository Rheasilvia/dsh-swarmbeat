import { createDshProviderToolkit, type DshRuntimeProvider } from '@host/adapter'
import { createDsh03RuntimeProviderWithToolkit, createProviderPlugin } from './dsh-03.ts'

export function createDsh03RuntimeProvider(): DshRuntimeProvider {
  return createDsh03RuntimeProviderWithToolkit(createDshProviderToolkit())
}

export function createDsh03RuntimeProviderPlugin() {
  return createProviderPlugin(createDshProviderToolkit())
}
