import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  getRoleCapabilities,
  isNarratorMember,
  memberWorkspacesOf,
  type SwarmMemberRole,
  type WorkspaceDescriptor,
} from '@shared'
import type { AssembledPromptSection } from '@shared/prompts'
import { SwarmAddCodedError } from '@host/swarm'
import {
  buildSwarmToolsForMember,
  SWARM_DENIED_BUILTIN_TOOLS,
} from '../plugins/tool-definitions.ts'
import { lookupOptionalService } from '../dsh-compat.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import type { DshSessionRegistry } from './session-registry.ts'
import { wireDshAgentLifecycle, type DshAgentLifecycleOptions } from './turn-hooks.ts'

function safeSectionOrder(agentCtx: Context): number {
  const promptSvc = lookupOptionalService(agentCtx, 'systemPrompt')
  if (promptSvc !== undefined && typeof promptSvc.getSectionOrder === 'function') {
    try {
      return promptSvc.getSectionOrder('TEAM_POLICY') + 10
    } catch {
      return 610
    }
  }
  return 610
}

function grantSessionWritableRoot(
  ctx: Context,
  session: Agent['session'],
  directory: string,
  disposers: Array<() => void>,
): void {
  const sandboxPolicy = lookupOptionalService(ctx, 'sandboxPolicy')
  if (sandboxPolicy === undefined || typeof sandboxPolicy.registerWritableRoot !== 'function') {
    return
  }
  mkdirSync(directory, { recursive: true })
  const dispose = sandboxPolicy.registerWritableRoot(session, directory)
  disposers.push(dispose)
}

function restrictBuiltinTools(agent: Agent): () => void {
  const { tools } = agent.ctx
  const deny = [...SWARM_DENIED_BUILTIN_TOOLS]
  try {
    return tools.restrict({ deny })
  } catch (error) {
    if (!(error instanceof Error) || !('definitions' in tools)) throw error
    const missing =
      /^tools\.restrict\(\) names unknown global tools? (.+?); known global tools: /.exec(
        error.message,
      )?.[1]
    if (!missing) throw error
    const unknownNames = new Set(missing.split(', '))
    return tools.restrict({ deny: deny.filter((name) => !unknownNames.has(JSON.stringify(name))) })
  }
}

export interface DshAgentComposerDeps {
  readonly ctx: Context
  readonly registry: DshSessionRegistry
  readonly requireRuntime: () => DshAdapterRuntime
  readonly channels?: boolean
}

export class DshAgentComposer {
  private readonly ctx: Context
  private readonly registry: DshSessionRegistry
  private readonly requireRuntime: () => DshAdapterRuntime
  private readonly channelsOption: boolean | undefined

  private coordinatorInitialized = false
  private coordinatorBoardToolsRegistered = false
  private coordinatorRestrictionDisposer: (() => void) | null = null

  constructor(deps: DshAgentComposerDeps) {
    this.ctx = deps.ctx
    this.registry = deps.registry
    this.requireRuntime = deps.requireRuntime
    this.channelsOption = deps.channels
  }

  private isChannelsEnabled(): boolean {
    return this.channelsOption ?? this.requireRuntime().channelsEnabled ?? true
  }

  composeCoordinator(
    rootAgent: Agent,
    spec: {
      readonly baseSystemPrompt: string
      readonly promptSections?: readonly AssembledPromptSection[]
    },
  ): void {
    if (this.coordinatorInitialized) return
    this.coordinatorInitialized = true
    const runtime = this.requireRuntime()
    const tools = buildSwarmToolsForMember(runtime.executeTool, 'coordinator', {
      channels: this.isChannelsEnabled(),
    })
    this.registry.registerDisposer(rootAgent.ctx.tools.register(tools.swarm))
    this.applyCoordinatorRestriction(rootAgent)
    this.registerPromptSections(rootAgent, spec.baseSystemPrompt, spec.promptSections)
  }

  unlockCoordinatorBoardTools(rootAgent: Agent): void {
    if (this.coordinatorBoardToolsRegistered) return
    const runtime = this.requireRuntime()
    const tools = buildSwarmToolsForMember(runtime.executeTool, 'coordinator', {
      channels: this.isChannelsEnabled(),
    })
    this.registry.registerDisposer(
      rootAgent.ctx.tools.register(tools.post_message),
      rootAgent.ctx.tools.register(tools.read_board),
      rootAgent.ctx.tools.register(tools.swarm_wait),
    )
    this.coordinatorBoardToolsRegistered = true
  }

  applyCoordinatorRestriction(rootAgent: Agent): void {
    if (this.coordinatorRestrictionDisposer !== null) return
    this.coordinatorRestrictionDisposer = restrictBuiltinTools(rootAgent)
  }

  releaseCoordinatorRestriction(): void {
    const dispose = this.coordinatorRestrictionDisposer
    if (dispose === null) return
    this.coordinatorRestrictionDisposer = null
    try {
      dispose()
    } catch {
      return
    }
  }

  wireAgentLifecycle(agent: Agent, memberName: string, options?: DshAgentLifecycleOptions): void {
    wireDshAgentLifecycle(this.registry, this.requireRuntime(), agent, memberName, options)
  }

  async composeMember(
    agent: Agent,
    spec: {
      readonly memberName: string
      readonly forked?: boolean
      readonly initialTurnViaSubagent?: boolean
      readonly role: SwarmMemberRole
      readonly baseSystemPrompt: string
      readonly promptSections?: readonly AssembledPromptSection[]
      readonly overviewFile?: string
      readonly workspace: WorkspaceDescriptor | null
      readonly workspaces?: readonly WorkspaceDescriptor[]
    },
  ): Promise<void> {
    if (this.registry.hasComposed(agent)) return
    this.registry.markComposed(agent)
    const runtime = this.requireRuntime()
    const tools = buildSwarmToolsForMember(runtime.executeTool, spec.memberName, {
      channels: this.isChannelsEnabled(),
    })
    const capabilities = getRoleCapabilities({ name: spec.memberName, role: spec.role })
    const narrator = isNarratorMember({ name: spec.memberName, role: spec.role })

    this.registry.registerMemberDisposer(spec.memberName, agent.ctx.tools.register(tools.swarm))
    if (capabilities.canPostMessage) {
      this.registry.registerMemberDisposer(
        spec.memberName,
        agent.ctx.tools.register(tools.post_message),
      )
    }
    this.registry.registerMemberDisposer(
      spec.memberName,
      agent.ctx.tools.register(tools.read_board),
      agent.ctx.tools.register(tools.swarm_wait),
      restrictBuiltinTools(agent),
    )

    this.registerPromptSections(agent, spec.baseSystemPrompt, spec.promptSections, spec.memberName)

    if (spec.workspace !== null && (spec.forked || spec.workspace.kind !== 'inherit')) {
      const wd = lookupOptionalService(this.ctx, 'workingDirectory')
      try {
        const matches = () =>
          typeof wd?.get === 'function' && wd.get(agent.session) === spec.workspace?.path
        if (spec.workspace.kind !== 'inherit' || !matches()) {
          if (typeof wd?.set === 'function') {
            await wd.set(agent, spec.workspace.path)
          } else if (spec.forked) {
            throw new Error('working directory setter unavailable')
          }
        }
        if (spec.forked && !matches()) throw new Error('working directory not confirmed')
      } catch (cause) {
        if (!spec.forked) throw cause
        throw new SwarmAddCodedError(
          'fork_boundary_unsupported',
          `cannot verify the workspace for forked worker ${JSON.stringify(spec.memberName)}`,
          { cause },
        )
      }
    }

    const writableDisposers: Array<() => void> = []
    const writableDirs = new Set<string>()
    for (const ws of memberWorkspacesOf(spec)) {
      if (ws.owned && ws.path.length > 0) {
        writableDirs.add(ws.path)
      }
    }
    for (const dir of writableDirs) {
      grantSessionWritableRoot(this.ctx, agent.session, dir, writableDisposers)
    }
    if (narrator && spec.overviewFile !== undefined && spec.overviewFile.length > 0) {
      grantSessionWritableRoot(
        this.ctx,
        agent.session,
        dirname(spec.overviewFile),
        writableDisposers,
      )
    }
    this.registry.registerMemberDisposer(spec.memberName, ...writableDisposers)
    this.wireAgentLifecycle(
      agent,
      spec.memberName,
      spec.initialTurnViaSubagent ? { initialTurnViaSubagent: true } : undefined,
    )
  }

  private registerPromptSections(
    agent: Agent,
    baseSystemPrompt: string,
    promptSections?: readonly AssembledPromptSection[],
    memberName?: string,
  ): void {
    const baseOrder = safeSectionOrder(agent.ctx)
    const sections: readonly AssembledPromptSection[] =
      promptSections !== undefined && promptSections.length > 0
        ? promptSections
        : [
            {
              name: 'agy-swarm:protocol',
              role: 'protocol',
              orderOffset: 0,
              text: baseSystemPrompt,
            },
          ]

    const disposers = sections.map((section) =>
      agent.ctx.systemPrompt.section({
        name: section.name,
        order: baseOrder + section.orderOffset,
        text: section.text,
        interpolate: false,
      }),
    )
    if (memberName !== undefined) {
      this.registry.registerMemberDisposer(memberName, ...disposers)
    } else {
      this.registry.registerDisposer(...disposers)
    }
  }
}
