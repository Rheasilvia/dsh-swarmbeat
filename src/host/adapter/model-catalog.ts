import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {
  SwarmCatalogModel,
  SwarmExecutorModelConfig,
  SwarmModelEffortOption,
  SwarmModelsApiResponse,
} from '@shared'
import type { ModelCatalogQuery, SwarmModelCatalog, SwarmModelSelection } from '@host/swarm'
import { lookupOptionalService, requireDshLlm } from '../dsh-compat.ts'

export function toDshSelection(selection: SwarmModelSelection): ModelSelection {
  const { provider, model, reasoningEffort } = selection
  return reasoningEffort === undefined
    ? { provider, model }
    : { provider, model, reasoningEffort: ReasoningEffortId(reasoningEffort) }
}

export function applyDshModelSelection(agent: Agent, selection: ModelSelection): void {
  agent.model.select(selection)
  const applied = agent.model.current()
  if (
    applied?.provider !== selection.provider ||
    applied.model !== selection.model ||
    applied.reasoningEffort !== selection.reasoningEffort
  ) {
    throw new Error('Model selection was not applied')
  }
}

function formatReasoning(
  reasoning:
    | {
        readonly efforts?: readonly { readonly id: string; readonly name: string }[]
        readonly defaultEffort?: string
      }
    | undefined,
): { readonly efforts: readonly SwarmModelEffortOption[]; readonly defaultEffort?: string } {
  return {
    efforts: (reasoning?.efforts ?? []).map(({ id, name }) => ({ id, name })),
    ...(reasoning?.defaultEffort !== undefined ? { defaultEffort: reasoning.defaultEffort } : {}),
  }
}

export async function resolveDshModelInfo(
  ctx: Context,
  provider: string,
  model: string,
): Promise<
  | { readonly efforts: readonly SwarmModelEffortOption[]; readonly defaultEffort?: string }
  | undefined
> {
  const llm = requireDshLlm(ctx)
  if (typeof llm.resolveModelInfo !== 'function') return undefined
  const info = await llm.resolveModelInfo(provider, model)
  return formatReasoning(info.reasoning)
}

async function collectAllowedModels(ctx: Context, query: ModelCatalogQuery = {}) {
  const llm = requireDshLlm(ctx)
  const policy = query.forCoordinator
    ? undefined
    : lookupOptionalService(ctx, 'subagentModelSelection')
  const allowed =
    policy === undefined
      ? undefined
      : query.forSettings
        ? policy.allowedRoutes()
        : (policy.allowedRoutes() ?? [])
  const providers = llm
    .listProviders()
    .filter(
      ({ id }) =>
        (query.provider === undefined || query.provider === id) &&
        (allowed === undefined || allowed.some((route) => route.provider === id)),
    )
  const catalogs = await Promise.allSettled(providers.map(({ id }) => llm.listModels(id)))
  const entries: Array<{ readonly provider: string; readonly id: string; readonly name: string }> =
    []
  const unavailable: string[] = []
  for (const [index, catalog] of catalogs.entries()) {
    const provider = providers[index]!.id
    if (catalog.status === 'rejected') {
      unavailable.push(provider)
      continue
    }
    for (const { id, name } of catalog.value) {
      if (allowed && !allowed.some((route) => route.provider === provider && route.model === id))
        continue
      entries.push({ provider, id, name })
    }
  }
  return { llm, entries, unavailable }
}

export async function listDshModels(
  ctx: Context,
  query: ModelCatalogQuery = {},
): Promise<SwarmModelCatalog> {
  const { entries, unavailable } = await collectAllowedModels(ctx, query)
  return {
    models: entries.map(({ provider, id, name }) => ({
      provider,
      id,
      display_name: name,
      quota_remaining: null,
      quota_resets: null,
    })),
    ...(unavailable.length > 0 ? { unavailable_providers: unavailable } : {}),
  }
}

export async function validateDshExecutorChoice(
  ctx: Context,
  live: SwarmModelSelection | undefined,
  choice: SwarmExecutorModelConfig,
): Promise<422 | 503 | null> {
  const provider = choice.provider || live?.provider || ''
  const model = choice.model || live?.model || ''
  if (!provider || !model) return 422
  const { llm, entries, unavailable } = await collectAllowedModels(ctx, {
    provider,
    forSettings: true,
  })
  if (unavailable.length > 0) return 503
  if (!entries.some((e) => e.provider === provider && e.id === model)) return 422
  if (choice.effort) {
    const info = await resolveDshModelInfo(ctx, provider, model)
    if (!info) return 503
    if (!info.efforts.some((o) => o.id === choice.effort)) return 422
  }
  await llm.resolveCallConfig(
    toDshSelection(
      choice.effort ? { provider, model, reasoningEffort: choice.effort } : { provider, model },
    ),
  )
  return null
}

export async function listDshSettingsModels(ctx: Context): Promise<SwarmModelsApiResponse> {
  const { llm, entries, unavailable } = await collectAllowedModels(ctx, { forSettings: true })
  const resolved = await Promise.allSettled(
    entries.map(({ provider, id }) =>
      typeof llm.resolveModelInfo === 'function'
        ? llm.resolveModelInfo(provider, id)
        : Promise.reject(new Error('unavailable')),
    ),
  )
  const models: SwarmCatalogModel[] = []
  for (const [index, entry] of entries.entries()) {
    if (entry.provider.length === 0 || entry.id.length === 0) {
      throw new Error('Invalid catalog model identity')
    }
    const item = resolved[index]!
    if (item.status === 'fulfilled') {
      const r = formatReasoning(item.value.reasoning)
      if (r.efforts.some((opt) => opt.id.length === 0)) {
        throw new Error('Invalid catalog effort id')
      }
      models.push({
        provider: entry.provider,
        id: entry.id,
        display_name: item.value.name || entry.name,
        ...r,
        metadata_status: 'ready',
      })
    } else {
      models.push({
        provider: entry.provider,
        id: entry.id,
        display_name: entry.name,
        efforts: [],
        metadata_status: 'unavailable',
      })
    }
  }
  return {
    models,
    ...(unavailable.length > 0 ? { unavailable_providers: unavailable } : {}),
  }
}
