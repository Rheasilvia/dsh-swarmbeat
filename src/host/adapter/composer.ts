import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  getRoleCapabilities,
  isMonitorMember,
  isNarratorMember,
  isVerifierMember,
  memberWorkspacesOf,
  resolvePublicRole,
  type MemberConfinementState,
  type SwarmMemberDuty,
  type SwarmMemberRole,
  type SwarmPublicRole,
  type WorkspaceDescriptor,
} from '@shared'
import { skillsForPublicRole, type AssembledPromptSection } from '@host/agent'
import {
  buildSwarmToolsForMember,
  MONITOR_DENIED_TOOLS,
  NARRATOR_EXTRA_DENIED_TOOLS,
  VERIFIER_SHELL_DENIED_TOOLS,
  VERIFIER_WRITE_DENIED_TOOLS,
} from '@host/plugins'
import { lookupOptionalService } from '@host/compat'
import { restrictBuiltinTools } from './spawn/confinement.ts'
import type { DshRuntimeProvider } from './provider.ts'
import type { DshAdapterRuntime } from './runtime.ts'
import { drainDisposers, type DshSessionRegistry } from './sessions.ts'
import { wireDshAgentLifecycle, type DshAgentLifecycleOptions } from './hooks.ts'

function safeSectionOrder(agentCtx: Context): number {
  const promptSvc = lookupOptionalService(agentCtx, 'systemPrompt')
  if (typeof promptSvc?.getSectionOrder === 'function') {
    try {
      return promptSvc.getSectionOrder('TEAM_POLICY') + 10
    } catch {
      return 610
    }
  }
  return 610
}

export interface DshAgentComposerDeps {
  readonly ctx: Context
  readonly provider: DshRuntimeProvider
  readonly registry: DshSessionRegistry
  readonly requireRuntime: () => DshAdapterRuntime
  readonly channels?: boolean
}

export class DshAgentComposer {
  readonly #deps: DshAgentComposerDeps
  #init = false
  #unlocked = false
  #restrict: (() => void) | null = null
  readonly #cDisposers: Array<() => void> = []
  readonly #conf = new Map<string, MemberConfinementState>()

  constructor(deps: DshAgentComposerDeps) {
    this.#deps = deps
  }

  lastConfinementOf(name: string): MemberConfinementState | undefined {
    return this.#conf.get(name.toLowerCase())
  }

  #chOn(): boolean {
    return this.#deps.channels ?? this.#deps.requireRuntime().channelsEnabled ?? true
  }

  #coordTools() {
    return buildSwarmToolsForMember(this.#deps.requireRuntime().executeTool, 'coordinator', {
      channels: this.#chOn(),
      role: 'coordinator',
    })
  }

  composeCoordinator(
    rootAgent: Agent,
    spec: {
      readonly baseSystemPrompt: string
      readonly promptSections?: readonly AssembledPromptSection[]
    },
  ): void {
    if (this.#init) return
    const tools = this.#coordTools()
    try {
      this.#cDisposers.push(
        rootAgent.ctx.tools.register(tools.swarm),
        ...(tools.swarm_thread !== undefined
          ? [rootAgent.ctx.tools.register(tools.swarm_thread)]
          : []),
        ...(tools.swarm_task !== undefined ? [rootAgent.ctx.tools.register(tools.swarm_task)] : []),
        ...this.#regSkills(rootAgent, 'coordinator'),
      )
      this.applyCoordinatorRestriction(rootAgent)
      this.#regPrompts(rootAgent, spec.baseSystemPrompt, spec.promptSections)
      this.#init = true
    } catch (error) {
      this.detachCoordinatorSurface()
      throw error
    }
  }

  unlockCoordinatorBoardTools(rootAgent: Agent): void {
    if (this.#unlocked) return
    const tools = this.#coordTools()
    const added: Array<() => void> = []
    try {
      for (const tool of [
        tools.post_message,
        tools.read_board,
        tools.swarm_wait,
        ...(tools.stage_artifact !== undefined ? [tools.stage_artifact] : []),
      ]) {
        added.push(rootAgent.ctx.tools.register(tool))
      }
      this.#cDisposers.push(...added)
      this.#unlocked = true
    } catch (error) {
      drainDisposers(added)
      throw error
    }
  }

  detachCoordinatorSurface(): void {
    this.releaseCoordinatorRestriction()
    drainDisposers(this.#cDisposers)
    this.#init = false
    this.#unlocked = false
  }

  applyCoordinatorRestriction(rootAgent: Agent): void {
    if (this.#restrict !== null) return
    const disposers = [...restrictBuiltinTools(rootAgent, () => this.#conf.size > 0)]
    this.#restrict = () => drainDisposers(disposers)
  }

  releaseCoordinatorRestriction(): void {
    const dispose = this.#restrict
    if (dispose === null) return
    this.#restrict = null
    drainDisposers([dispose])
  }

  wireAgentLifecycle(agent: Agent, memberName: string, options?: DshAgentLifecycleOptions): void {
    wireDshAgentLifecycle(
      this.#deps.ctx,
      this.#deps.provider,
      this.#deps.registry,
      this.#deps.requireRuntime(),
      agent,
      memberName,
      options,
    )
  }

  async composeMember(
    agent: Agent,
    spec: {
      readonly memberName: string
      readonly forked?: boolean
      readonly initialTurnViaSubagent?: boolean
      readonly role: SwarmMemberRole
      readonly duty?: SwarmMemberDuty
      readonly publicRole?: SwarmPublicRole
      readonly baseSystemPrompt: string
      readonly promptSections?: readonly AssembledPromptSection[]
      readonly overviewFile?: string
      readonly workspace: WorkspaceDescriptor | null
      readonly workspaces?: readonly WorkspaceDescriptor[]
      readonly onConfinementResolved?: (state: MemberConfinementState) => void
    },
  ): Promise<void> {
    const { ctx, registry } = this.#deps
    if (registry.hasComposed(agent)) return
    registry.markComposed(agent)
    try {
      const runtime = this.#deps.requireRuntime()
      const roleFields = {
        role: spec.role,
        ...(spec.duty !== undefined ? { duty: spec.duty } : {}),
        ...(spec.publicRole !== undefined ? { public_role: spec.publicRole } : {}),
      }
      const memberRef = { name: spec.memberName, ...roleFields }
      const tools = buildSwarmToolsForMember(runtime.executeTool, spec.memberName, {
        channels: this.#chOn(),
        role: spec.role,
        ...(spec.duty !== undefined ? { duty: spec.duty } : {}),
        ...(spec.publicRole !== undefined ? { public_role: spec.publicRole } : {}),
      })
      const capabilities = getRoleCapabilities(memberRef)
      const narrator = isNarratorMember(memberRef)
      const monitor = isMonitorMember(memberRef)
      const verifier = isVerifierMember(memberRef)

      let extraDenied: readonly string[] = []
      if (verifier) {
        const confinement = this.#deps.provider.resolveVerifierConfinement(ctx, agent.session)
        const name = spec.memberName.toLowerCase()
        this.#conf.set(name, confinement)
        registry.registerMemberDisposer(name, () => this.#conf.delete(name))
        spec.onConfinementResolved?.(confinement)
        extraDenied =
          confinement === 'verified'
            ? VERIFIER_WRITE_DENIED_TOOLS
            : [...VERIFIER_WRITE_DENIED_TOOLS, ...VERIFIER_SHELL_DENIED_TOOLS]
      } else if (monitor) {
        if (typeof agent.ctx.tools.guard !== 'function')
          throw new Error('Monitor requires DSH tools.guard')
        extraDenied = MONITOR_DENIED_TOOLS
      } else if (narrator) {
        extraDenied = NARRATOR_EXTRA_DENIED_TOOLS
      }

      registry.registerMemberDisposer(
        spec.memberName,
        agent.ctx.tools.register(tools.swarm),
        ...(tools.swarm_task !== undefined ? [agent.ctx.tools.register(tools.swarm_task)] : []),
        ...(capabilities.canPostMessage ? [agent.ctx.tools.register(tools.post_message)] : []),
        agent.ctx.tools.register(tools.read_board),
        agent.ctx.tools.register(tools.swarm_wait),
        ...(capabilities.canStageArtifact && tools.stage_artifact !== undefined
          ? [agent.ctx.tools.register(tools.stage_artifact)]
          : []),
        ...this.#regSkills(agent, resolvePublicRole(memberRef)),
        ...restrictBuiltinTools(
          agent,
          () => this.#conf.size > 0,
          extraDenied,
          verifier ? memberWorkspacesOf(spec) : undefined,
        ),
      )

      this.#regPrompts(agent, spec.baseSystemPrompt, spec.promptSections, spec.memberName)

      const workspaceDisposers = await this.#deps.provider.bindMemberWorkspaces({
        ctx,
        workspaceAuthority: runtime.workspaceAuthority,
        agent,
        memberName: spec.memberName,
        forked: spec.forked === true,
        verifier,
        narrator,
        workspace: spec.workspace,
        ...(spec.workspaces !== undefined ? { workspaces: spec.workspaces } : {}),
        ...(spec.overviewFile !== undefined ? { overviewFile: spec.overviewFile } : {}),
      })
      registry.registerMemberDisposer(spec.memberName, ...workspaceDisposers)
      this.wireAgentLifecycle(
        agent,
        spec.memberName,
        spec.initialTurnViaSubagent ? { initialTurnViaSubagent: true } : undefined,
      )
    } catch (error) {
      registry.unmarkComposed(agent)
      throw error
    }
  }

  #regSkills(agent: Agent, publicRole: SwarmPublicRole): Array<() => void> {
    const skillsSvc = lookupOptionalService(agent.ctx, 'skills')
    if (typeof skillsSvc?.register !== 'function') return []
    const register = skillsSvc.register.bind(skillsSvc)
    return skillsForPublicRole(publicRole, { channels: this.#chOn() }).map((skill) =>
      register(skill),
    )
  }

  #regPrompts(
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
      this.#deps.registry.registerMemberDisposer(memberName, ...disposers)
    } else {
      this.#cDisposers.push(...disposers)
    }
  }
}
