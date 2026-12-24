import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SwarmModelDescriptor } from '@shared'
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

export async function listDshModels(
  ctx: Context,
  query: ModelCatalogQuery = {},
): Promise<SwarmModelCatalog> {
  const llm = requireDshLlm(ctx)
  const policy = query.forCoordinator
    ? undefined
    : lookupOptionalService(ctx, 'subagentModelSelection')
  const allowed = policy === undefined ? undefined : (policy.allowedRoutes() ?? [])
  const providers = llm
    .listProviders()
    .filter(
      ({ id }) =>
        (query.provider === undefined || query.provider === id) &&
        (allowed === undefined || allowed.some((route) => route.provider === id)),
    )
  const catalogs = await Promise.allSettled(providers.map(async ({ id }) => llm.listModels(id)))
  const models: SwarmModelDescriptor[] = []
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
      models.push({
        provider,
        id,
        display_name: name,
        quota_remaining: null,
        quota_resets: null,
      })
    }
  }
  return { models, ...(unavailable.length > 0 ? { unavailable_providers: unavailable } : {}) }
}
