import type { HostProviderModule } from '@host/adapter'

function failNotImplemented(): never {
  throw new Error('DSH 0.4 runtime provider is not implemented yet.')
}

export const createProviderPlugin: HostProviderModule['createProviderPlugin'] = failNotImplemented()
