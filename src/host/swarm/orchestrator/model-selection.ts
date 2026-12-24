import type { SwarmMemberRecord, SwarmModelDescriptor } from '@shared'
import type {
  ModelCatalogQuery,
  SwarmAgentAdapter,
  SwarmModelCatalog,
  SwarmModelSelection,
} from '../adapter.ts'
import type { SwarmModelArgs } from './command-schemas.ts'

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
