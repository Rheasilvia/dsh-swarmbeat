import { PROMPT_FRAGMENTS } from './prompts/registry.ts'
import { resolveEffectiveRole } from './role-policy.ts'
import type { SwarmMemberRole, SwarmWorkspaceMode } from './types.ts'

export interface PromptCapabilities {
  readonly channels: boolean
  readonly monitor: boolean
  readonly narrator: boolean
  readonly openBoard: boolean
}

export const DEFAULT_PROMPT_CAPABILITIES: PromptCapabilities = {
  channels: true,
  monitor: true,
  narrator: false,
  openBoard: true,
}

export interface PromptWorkspaceSpec {
  readonly kind: SwarmWorkspaceMode
  readonly path: string
}

export type PromptSectionRole = 'protocol' | 'runtime'

export interface AssembledPromptSection {
  readonly name: 'agy-swarm:protocol' | 'agy-swarm:runtime'
  readonly role: PromptSectionRole
  readonly orderOffset: 0 | 1
  readonly text: string
}

export interface AssembledSystemPrompt {
  readonly effectiveRole: SwarmMemberRole
  readonly sections: readonly AssembledPromptSection[]
  readonly fullText: string
}

export interface BuildSystemPromptOptions {
  readonly role: SwarmMemberRole
  readonly name: string
  readonly capabilities?: Partial<PromptCapabilities> | undefined
  readonly workspace?: PromptWorkspaceSpec | null | undefined
  readonly overviewFile?: string | undefined
}

const PLACEHOLDER_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g

function renderPromptTemplate(
  template: string,
  variables: Readonly<Record<string, string | undefined>>,
): string {
  return template.replace(PLACEHOLDER_PATTERN, (_fullMatch, rawKey: string) => {
    const key = rawKey.trim()
    if (!Object.hasOwn(variables, key)) {
      throw new Error(`Unresolved prompt template placeholder: "{{${key}}}"`)
    }
    const value = variables[key]
    if (value === undefined) {
      throw new Error(`Unresolved prompt template placeholder: "{{${key}}}"`)
    }
    return value
  })
}

function resolveCapabilities(overrides?: Partial<PromptCapabilities>): PromptCapabilities {
  return {
    channels: overrides?.channels ?? DEFAULT_PROMPT_CAPABILITIES.channels,
    monitor: overrides?.monitor ?? DEFAULT_PROMPT_CAPABILITIES.monitor,
    narrator: overrides?.narrator ?? DEFAULT_PROMPT_CAPABILITIES.narrator,
    openBoard: overrides?.openBoard ?? DEFAULT_PROMPT_CAPABILITIES.openBoard,
  }
}

function joinMarkdownFragments(fragments: readonly string[]): string {
  return fragments
    .map((fragment) => fragment.trim())
    .filter((fragment) => fragment.length > 0)
    .join('\n\n')
}

function selectProtocolFragments(
  effectiveRole: SwarmMemberRole,
  capabilities: PromptCapabilities,
): readonly string[] {
  const { shared, roles, capabilities: capFragments } = PROMPT_FRAGMENTS

  switch (effectiveRole) {
    case 'coordinator': {
      const fragments: string[] = [
        roles.coordinatorCore,
        roles.coordinatorLifecycle,
        shared.boardTools,
        shared.addressing,
        shared.workspacesAndQuota,
      ]
      if (capabilities.channels) fragments.push(capFragments.channels)
      if (capabilities.monitor) fragments.push(capFragments.coordinatorMonitor)
      if (capabilities.narrator) fragments.push(capFragments.coordinatorNarrator)
      if (capabilities.openBoard) fragments.push(capFragments.coordinatorOpenBoard)
      return fragments
    }
    case 'worker':
    case 'verifier': {
      const fragments: string[] = [
        roles.workerCore,
        shared.boardTools,
        shared.addressing,
        shared.workspacesAndQuota,
      ]
      if (capabilities.channels) fragments.push(capFragments.channels)
      fragments.push(roles.workerHelpers)
      return fragments
    }
    case 'monitor': {
      const fragments: string[] = [roles.monitorCore, shared.boardTools, shared.addressing]
      if (capabilities.channels) fragments.push(capFragments.channelsObserver)
      return fragments
    }
    case 'narrator': {
      const fragments: string[] = [roles.narratorCore, shared.boardTools, shared.addressing]
      if (capabilities.channels) fragments.push(capFragments.channelsObserver)
      return fragments
    }
  }
}

function buildRuntimeText(
  effectiveRole: SwarmMemberRole,
  options: BuildSystemPromptOptions,
): string {
  const { runtime } = PROMPT_FRAGMENTS
  const parts: string[] = []

  if (effectiveRole !== 'coordinator' || options.name !== 'coordinator') {
    parts.push(
      renderPromptTemplate(runtime.member, {
        name: options.name,
        role: effectiveRole,
      }),
    )
  }

  if (
    options.workspace !== undefined &&
    options.workspace !== null &&
    options.workspace.kind !== 'inherit'
  ) {
    parts.push(
      renderPromptTemplate(runtime.workspace, {
        workspaceKind: options.workspace.kind,
        workspacePath: options.workspace.path,
      }),
    )
  }

  if (
    effectiveRole === 'narrator' &&
    options.overviewFile !== undefined &&
    options.overviewFile.length > 0
  ) {
    parts.push(
      renderPromptTemplate(runtime.narrator, {
        overviewFile: options.overviewFile,
      }),
    )
  }

  return joinMarkdownFragments(parts)
}

export function assembleSystemPrompt(options: BuildSystemPromptOptions): AssembledSystemPrompt {
  const effectiveRole = resolveEffectiveRole({ name: options.name, role: options.role })
  const capabilities = resolveCapabilities(options.capabilities)
  const protocolRaw = joinMarkdownFragments(selectProtocolFragments(effectiveRole, capabilities))
  const protocolText = renderPromptTemplate(protocolRaw, {})
  const runtimeText = buildRuntimeText(effectiveRole, options)

  const sections: AssembledPromptSection[] = [
    {
      name: 'agy-swarm:protocol',
      role: 'protocol',
      orderOffset: 0,
      text: protocolText,
    },
  ]

  if (runtimeText.length > 0) {
    sections.push({
      name: 'agy-swarm:runtime',
      role: 'runtime',
      orderOffset: 1,
      text: runtimeText,
    })
  }

  return {
    effectiveRole,
    sections,
    fullText: sections.map((section) => section.text).join('\n\n'),
  }
}

export function buildSystemPrompt(options: BuildSystemPromptOptions): string {
  return assembleSystemPrompt(options).fullText
}

export function buildMonitorTickPrompt(): string {
  return '[monitor] tick: check the swarm for a stall'
}
