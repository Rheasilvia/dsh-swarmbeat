import type { SwarmExecutorModelConfig, SwarmMemberRecord, SwarmModelDescriptor } from '@shared'
import type {
  ModelCatalogQuery,
  SwarmAgentAdapter,
  SwarmModelCatalog,
  SwarmModelSelection,
} from '../adapter.ts'
import type { SwarmModelArgs } from '../commands/schemas.ts'

const SETTINGS_HINT = ' Update Executor settings in /swarmit settings.'

function failSettings(message: string, cause?: unknown): never {
  throw new Error(`${message}${SETTINGS_HINT}`, cause !== undefined ? { cause } : undefined)
}

function isCurrent(entry: SwarmModelDescriptor, current: SwarmModelSelection): boolean {
  return entry.provider === current.provider && entry.id === current.model
}

export async function availableModels(
  adapter: SwarmAgentAdapter,
  current: SwarmModelSelection | undefined,
  query: ModelCatalogQuery = {},
): Promise<SwarmModelCatalog> {
  const catalog = await adapter.listModels(query)
  if (
    !current ||
    (query.provider !== undefined && query.provider !== current.provider) ||
    catalog.models.some((entry) => isCurrent(entry, current))
  )
    return catalog
  return {
    ...catalog,
    models: [
      ...catalog.models,
      {
        provider: current.provider,
        id: current.model,
        display_name: current.model,
        quota_remaining: null,
        quota_resets: null,
      },
    ],
  }
}

function matchModel(
  catalog: SwarmModelCatalog,
  provider: string | undefined,
  model: string,
  current: SwarmModelSelection | undefined,
): SwarmModelSelection {
  if (catalog.unavailable_providers?.length) {
    throw new Error(
      provider === undefined
        ? 'Incomplete catalog. Specify provider and model.'
        : `Cannot list models for ${JSON.stringify(provider)}.`,
    )
  }
  const matches = catalog.models.filter((entry) =>
    provider === undefined
      ? entry.id === model || `${entry.provider}/${entry.id}` === model
      : entry.provider === provider && entry.id === model,
  )
  const [match] = matches
  if (!match) throw new Error(`Unknown model ${JSON.stringify(model)}. Check swarm models.`)
  if (matches.length > 1)
    throw new Error(`Ambiguous model ${JSON.stringify(model)}. Specify provider and model.`)
  return current && isCurrent(match, current)
    ? current
    : { provider: match.provider, model: match.id }
}

export async function resolveRequestedModel(
  adapter: SwarmAgentAdapter,
  actor: SwarmMemberRecord,
  { provider, model }: Pick<SwarmModelArgs, 'provider' | 'model'>,
  forCoordinator = false,
): Promise<SwarmModelSelection> {
  const live = adapter.currentModel(actor)
  let selection = live && { ...live }
  if (
    model !== undefined &&
    (model !== selection?.model || (provider !== undefined && provider !== selection.provider))
  ) {
    const catalog = await availableModels(adapter, selection, { provider, forCoordinator })
    selection = matchModel(catalog, provider, model, selection)
  }
  if (!selection) throw new Error('No active model. Specify provider and model.')
  await adapter.validateModel?.(selection)
  return Object.freeze(selection)
}

async function hasSupportedEffort(
  adapter: SwarmAgentAdapter,
  provider: string,
  model: string,
  effort: string,
): Promise<boolean | undefined> {
  if (!adapter.resolveModelInfo) return undefined
  const info = await adapter.resolveModelInfo(provider, model)
  return info ? info.efforts.some((entry) => entry.id === effort) : undefined
}

function isValidChoiceField(value: string): boolean {
  return value.length === 0 || value.trim().length > 0
}

export async function resolveAddModelSelection(
  adapter: SwarmAgentAdapter,
  live: SwarmModelSelection | undefined,
  cfg: SwarmExecutorModelConfig | undefined,
): Promise<SwarmModelSelection> {
  const provider = cfg?.provider ?? ''
  const model = cfg?.model ?? ''
  const effort = cfg?.effort ?? ''
  if (!isValidChoiceField(provider) || !isValidChoiceField(model) || !isValidChoiceField(effort)) {
    failSettings('Invalid Executor model setting.')
  }
  if (provider.length > 0 !== model.length > 0) {
    failSettings('Incomplete Executor model setting.')
  }
  if (model.length === 0) {
    if (!live) failSettings('No active model.')
    let selection: SwarmModelSelection = { ...live }
    if (effort.length > 0) {
      const supported = await hasSupportedEffort(adapter, live.provider, live.model, effort).catch(
        () => false,
      )
      selection = supported
        ? { provider: live.provider, model: live.model, reasoningEffort: effort }
        : { provider: live.provider, model: live.model }
    }
    try {
      await adapter.validateModel?.(selection)
    } catch (error) {
      failSettings('Selected Executor model is unavailable.', error)
    }
    return Object.freeze(selection)
  }
  let catalog: SwarmModelCatalog
  try {
    catalog = await adapter.listModels({ provider, forSettings: true })
  } catch (error) {
    failSettings(`Configured provider ${JSON.stringify(provider)} is unavailable.`, error)
  }
  if (catalog.unavailable_providers?.length) {
    failSettings(`Configured provider ${JSON.stringify(provider)} is unavailable.`)
  }
  if (!catalog.models.some((entry) => entry.provider === provider && entry.id === model)) {
    failSettings(`Configured Executor model ${provider}/${model} is unavailable or disallowed.`)
  }
  if (effort.length > 0) {
    const supported = await hasSupportedEffort(adapter, provider, model, effort).catch(
      () => undefined,
    )
    if (supported !== true) {
      failSettings(
        `Configured Executor effort ${JSON.stringify(effort)} is unsupported for ${provider}/${model}.`,
      )
    }
  }
  const selection: SwarmModelSelection =
    effort.length > 0 ? { provider, model, reasoningEffort: effort } : { provider, model }
  try {
    await adapter.validateModel?.(selection)
  } catch (error) {
    failSettings(`Configured Executor model ${provider}/${model} is unavailable.`, error)
  }
  return Object.freeze(selection)
}
