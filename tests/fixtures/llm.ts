import type LlmRuntime from '@deepseek-ai/dsh-llm'

export function mockLlm(
  onListProviders?: () => void,
): Pick<LlmRuntime, 'listProviders' | 'listModels' | 'resolveCallConfig'> {
  return {
    listProviders: () => {
      onListProviders?.()
      return [{ id: 'mock', name: 'Mock' }]
    },
    listModels: async (provider) =>
      ['mock-fast', 'mock-backup'].map((id) => ({ provider, id, name: id })),
    resolveCallConfig: async (selection) => selection,
  }
}
