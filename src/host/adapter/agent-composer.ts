import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  getRoleCapabilities,
  isMonitorMember,
  isNarratorMember,
  isVerifierMember,
  memberWorkspacesOf,
  type MemberConfinementState,
  type SwarmMemberDuty,
  type SwarmMemberRole,
  type SwarmPublicRole,
  type WorkspaceDescriptor,
} from '@shared'
import type { AssembledPromptSection } from '@shared/prompts'
import { SwarmAddCodedError } from '@host/swarm'
import { isSamePath } from '@host/platform'
import {
  buildSwarmToolsForMember,
  MONITOR_DENIED_TOOLS,
  NARRATOR_EXTRA_DENIED_TOOLS,
  VERIFIER_SHELL_DENIED_TOOLS,
  VERIFIER_WRITE_DENIED_TOOLS,
} from '../plugins/tool-definitions.ts'
import { lookupOptionalService, readAgentWorkingDirectory } from '../dsh-compat.ts'
import {
  grantSessionWritableRoot,
  resolveVerifierSandboxConfinement,
  restrictBuiltinTools,
  type WritableRootGrantContext,
} from './confinement.ts'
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
  private readonly coordinatorSurfaceDisposers: Array<() => void> = []
  private readonly confinementByMember = new Map<string, MemberConfinementState>()

  constructor(deps: DshAgentComposerDeps) {
    this.ctx = deps.ctx
    this.registry = deps.registry
    this.requireRuntime = deps.requireRuntime
    this.channelsOption = deps.channels
  }

  lastConfinementOf(name: string): MemberConfinementState | undefined {
    return this.confinementByMember.get(name.toLowerCase())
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
    const runtime = this.requireRuntime()
    const tools = buildSwarmToolsForMember(runtime.executeTool, 'coordinator', {
      channels: this.isChannelsEnabled(),
      role: 'coordinator',
    })
    try {
      this.coordinatorSurfaceDisposers.push(rootAgent.ctx.tools.register(tools.swarm))
      this.applyCoordinatorRestriction(rootAgent)
      this.registerPromptSections(rootAgent, spec.baseSystemPrompt, spec.promptSections)
      this.coordinatorInitialized = true
    } catch (error) {
      this.detachCoordinatorSurface()
      throw error
    }
  }

  unlockCoordinatorBoardTools(rootAgent: Agent): void {
    if (this.coordinatorBoardToolsRegistered) return
    const runtime = this.requireRuntime()
    const tools = buildSwarmToolsForMember(runtime.executeTool, 'coordinator', {
      channels: this.isChannelsEnabled(),
      role: 'coordinator',
    })
    const added: Array<() => void> = []
    try {
      for (const tool of [
        tools.post_message,
        tools.read_board,
        tools.swarm_wait,
        ...(tools.stage_artifact !== undefined ? [tools.stage_artifact] : []),
      ]) {
        const dispose = rootAgent.ctx.tools.register(tool)
        added.push(dispose)
        this.coordinatorSurfaceDisposers.push(dispose)
      }
      this.coordinatorBoardToolsRegistered = true
    } catch (error) {
      for (const dispose of added) {
        const idx = this.coordinatorSurfaceDisposers.indexOf(dispose)
        if (idx >= 0) this.coordinatorSurfaceDisposers.splice(idx, 1)
        try {
          dispose()
        } catch {
          continue
        }
      }
      throw error
    }
  }

  detachCoordinatorSurface(): void {
    this.releaseCoordinatorRestriction()
    for (const dispose of this.coordinatorSurfaceDisposers.splice(0)) {
      try {
        dispose()
      } catch {
        continue
      }
    }
    this.coordinatorInitialized = false
    this.coordinatorBoardToolsRegistered = false
  }

  applyCoordinatorRestriction(rootAgent: Agent): void {
    if (this.coordinatorRestrictionDisposer !== null) return
    const [dispose] = restrictBuiltinTools(rootAgent)
    this.coordinatorRestrictionDisposer = dispose ?? null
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
    if (this.registry.hasComposed(agent)) return
    this.registry.markComposed(agent)
    const runtime = this.requireRuntime()
    const memberRef = {
      name: spec.memberName,
      role: spec.role,
      ...(spec.duty !== undefined ? { duty: spec.duty } : {}),
      ...(spec.publicRole !== undefined ? { public_role: spec.publicRole } : {}),
    }
    const tools = buildSwarmToolsForMember(runtime.executeTool, spec.memberName, {
      channels: this.isChannelsEnabled(),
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
      const confinement = resolveVerifierSandboxConfinement(this.ctx, agent.session)
      this.confinementByMember.set(spec.memberName.toLowerCase(), confinement)
      spec.onConfinementResolved?.(confinement)
      extraDenied =
        confinement === 'verified'
          ? VERIFIER_WRITE_DENIED_TOOLS
          : [...VERIFIER_WRITE_DENIED_TOOLS, ...VERIFIER_SHELL_DENIED_TOOLS]
    } else if (monitor) {
      extraDenied = MONITOR_DENIED_TOOLS
    } else if (narrator) {
      extraDenied = NARRATOR_EXTRA_DENIED_TOOLS
    }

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
      ...(capabilities.canStageArtifact && tools.stage_artifact !== undefined
        ? [agent.ctx.tools.register(tools.stage_artifact)]
        : []),
      ...restrictBuiltinTools(agent, extraDenied),
    )

    this.registerPromptSections(agent, spec.baseSystemPrompt, spec.promptSections, spec.memberName)

    if (spec.workspace !== null && (spec.forked || spec.workspace.kind !== 'inherit')) {
      const workspace = spec.workspace
      const wd = lookupOptionalService(this.ctx, 'workingDirectory')
      try {
        const matches = () => {
          if (typeof wd?.get !== 'function') return false
          const current = wd.get(agent.session)
          return typeof current === 'string' && isSamePath(current, workspace.path)
        }
        if (workspace.kind !== 'inherit' || !matches()) {
          if (workspace.owned && workspace.path.length > 0) {
            mkdirSync(workspace.path, { recursive: true })
          }
          if (typeof wd?.set === 'function') {
            await wd.set(agent, workspace.path)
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

    const activeWorkingDirectory = readAgentWorkingDirectory(this.ctx, agent)
    const writableDisposers: Array<() => void> = []
    const grantCtx: WritableRootGrantContext = {
      ctx: this.ctx,
      session: agent.session,
      activeWorkingDirectory,
      registeredDirs: [],
      disposers: writableDisposers,
    }
    try {
      if (!verifier) {
        for (const ws of memberWorkspacesOf(spec)) {
          if (ws.owned && ws.path.length > 0) {
            grantSessionWritableRoot(grantCtx, ws.path)
          }
        }
      }
      if (narrator && spec.overviewFile !== undefined && spec.overviewFile.length > 0) {
        grantSessionWritableRoot(grantCtx, dirname(spec.overviewFile))
      }
    } finally {
      this.registry.registerMemberDisposer(spec.memberName, ...writableDisposers)
    }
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
      this.coordinatorSurfaceDisposers.push(...disposers)
    }
  }
}
