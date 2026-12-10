import type { Context } from '@deepseek-ai/cordis'
import type { Agent, ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-subagent'
import type { SwarmModelDescriptor } from '#protocol'
import type { CreateMemberSpec } from '#swarm'

export function shouldUseSubagentActivation(ctx: Context, spec: CreateMemberSpec): boolean {
  const subagents = ctx.reflect.get('subagents') as Context['subagents'] | undefined
  if (subagents === undefined) return false
  if (spec.forkFrom === null) return true
  return spec.forkFrom.name === 'coordinator' && spec.addedBy === 'coordinator'
}

export function getSubagentRuntimeFromCtx(ctx: Context): NonNullable<Context['subagents']> {
  const subagents = ctx.reflect.get('subagents') as Context['subagents'] | undefined
  if (subagents === undefined) {
    throw new Error('subagent runtime is unavailable for swarm worker creation')
  }
  return subagents
}

export function getAgentRegistryFromCtx(ctx: Context): NonNullable<Context['agents']> {
  const agents = ctx.reflect.get('agents') as Context['agents'] | undefined
  if (agents === undefined) {
    throw new Error('agent registry is unavailable for swarm member operations')
  }
  return agents
}

export function resolveDshModelSelection(
  model: string,
  referenceAgent: Agent,
  rootAgent: Agent,
): ModelSelection {
  const current = referenceAgent.model.current() ?? rootAgent.model.current()
  const slashIdx = model.indexOf('/')
  if (slashIdx > 0 && slashIdx < model.length - 1) {
    return {
      provider: model.slice(0, slashIdx),
      model: model.slice(slashIdx + 1),
    }
  }
  return {
    provider: current?.provider ?? 'default',
    model,
  }
}

export function listDshModels(ctx: Context, rootAgent: Agent): readonly SwarmModelDescriptor[] {
  const out = new Map<string, SwarmModelDescriptor>()
  const llm = ctx.reflect.get('llm') as
    | {
        listProviders?: () => readonly {
          readonly id: string
          readonly name: string
          readonly models?: readonly string[]
        }[]
        listConfigurableProviders?: () => readonly {
          readonly id?: string
          readonly models?: readonly { readonly id: string; readonly name?: string }[]
        }[]
      }
    | undefined

  if (llm !== undefined && typeof llm.listProviders === 'function') {
    for (const provider of llm.listProviders()) {
      if (provider.models !== undefined) {
        for (const modelId of provider.models) {
          out.set(modelId, {
            id: modelId,
            display_name: modelId,
            quota_remaining: null,
            quota_resets: null,
          })
        }
      }
    }
  }

  if (llm !== undefined && typeof llm.listConfigurableProviders === 'function') {
    for (const provider of llm.listConfigurableProviders()) {
      if (provider.models !== undefined) {
        for (const model of provider.models) {
          out.set(model.id, {
            id: model.id,
            display_name: model.name ?? model.id,
            quota_remaining: null,
            quota_resets: null,
          })
        }
      }
    }
  }

  const coordSelection = rootAgent.model.current()
  if (coordSelection !== undefined && !out.has(coordSelection.model)) {
    out.set(coordSelection.model, {
      id: coordSelection.model,
      display_name: coordSelection.model,
      quota_remaining: null,
      quota_resets: null,
    })
  }

  return [...out.values()]
}
