import { PROMPT_FRAGMENTS } from './prompts/registry.ts'
import { resolveEffectiveRole, resolvePublicRole } from './role-policy.ts'
import type {
  MemberConfinementState,
  SwarmMemberDuty,
  SwarmMemberRole,
  SwarmMonitorMode,
  SwarmPromptVariant,
  SwarmPublicRole,
  SwarmWorkspaceMode,
} from './types.ts'

export type PromptVariant = SwarmPromptVariant

export const DEFAULT_PROMPT_VARIANT: PromptVariant = 'base'

export interface PromptCapabilities {
  readonly channels: boolean
  readonly monitor: boolean
  readonly monitorMode?: SwarmMonitorMode | undefined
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
  readonly publicRole: SwarmPublicRole
  readonly variant: PromptVariant
  readonly sections: readonly AssembledPromptSection[]
  readonly fullText: string
}

export interface BuildSystemPromptOptions {
  readonly role: SwarmMemberRole
  readonly duty?: SwarmMemberDuty | undefined
  readonly confinement?: MemberConfinementState | undefined
  readonly name: string
  readonly variant?: PromptVariant | undefined
  readonly capabilities?: Partial<PromptCapabilities> | undefined
  readonly workspace?: PromptWorkspaceSpec | null | undefined
  readonly overviewFile?: string | undefined
  readonly channels?: readonly string[] | undefined
  readonly homeChannel?: string | undefined
}

export function normalizePromptVariant(value?: unknown): PromptVariant {
  if (typeof value !== 'string') return DEFAULT_PROMPT_VARIANT
  const normalized = value.trim().toLowerCase()
  if (normalized === 'coordination' || normalized === 'sizing') return normalized
  return DEFAULT_PROMPT_VARIANT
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
    ...(overrides?.monitorMode !== undefined ? { monitorMode: overrides.monitorMode } : {}),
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
  publicRole: SwarmPublicRole,
  variant: PromptVariant,
  capabilities: PromptCapabilities,
): readonly string[] {
  const { shared, roles, capabilities: capFragments } = PROMPT_FRAGMENTS
  const workspacesAndQuota =
    variant === 'coordination' ? shared.workspacesAndQuotaCoordination : shared.workspacesAndQuota

  switch (publicRole) {
    case 'coordinator': {
      const core =
        variant === 'coordination'
          ? roles.coordinatorCoreCoordination
          : variant === 'sizing'
            ? roles.coordinatorCoreSizing
            : roles.coordinatorCore
      const lifecycle =
        variant === 'sizing' ? roles.coordinatorLifecycleSizing : roles.coordinatorLifecycle
      const fragments: string[] = [
        core,
        lifecycle,
        roles.coordinatorControl,
        shared.boardTools,
        roles.coordinatorStage,
        shared.addressing,
        workspacesAndQuota,
      ]
      if (capabilities.channels) fragments.push(capFragments.channels)
      if (
        capabilities.monitor &&
        (capabilities.monitorMode === undefined || capabilities.monitorMode === 'active')
      ) {
        fragments.push(capFragments.coordinatorMonitor)
      }
      if (capabilities.narrator) fragments.push(capFragments.coordinatorNarrator)
      if (capabilities.openBoard) fragments.push(capFragments.coordinatorOpenBoard)
      return fragments
    }
    case 'worker': {
      const core = variant === 'sizing' ? roles.workerCoreSizing : roles.workerCore
      const helpers =
        variant === 'coordination' ? roles.workerHelpersCoordination : roles.workerHelpers
      const fragments: string[] = [
        core,
        shared.boardTools,
        roles.workerStage,
        shared.addressing,
        workspacesAndQuota,
      ]
      if (capabilities.channels) fragments.push(capFragments.channels)
      fragments.push(helpers)
      return fragments
    }
    case 'verifier': {
      const fragments: string[] = [roles.verifierCore, shared.boardTools, shared.addressing]
      if (capabilities.channels) fragments.push(capFragments.channels)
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

function renderWorkerChannelsParagraph(
  publicRole: SwarmPublicRole,
  capabilities: PromptCapabilities,
  options: BuildSystemPromptOptions,
): string | null {
  if (!capabilities.channels || (publicRole !== 'worker' && publicRole !== 'verifier')) return null
  const normalized = (options.channels ?? [])
    .map((ch) => ch.trim().replace(/^#/, '').toLowerCase())
    .filter((ch) => ch.length > 0)
  if (normalized.includes('*')) return null
  const nonMain = [...new Set(normalized.filter((ch) => ch !== 'main'))]
  if (nonMain.length === 0) return null
  const rawHome = (options.homeChannel ?? '').trim().replace(/^#/, '').toLowerCase()
  const homeChannel =
    rawHome.length > 0 && rawHome !== 'main' && nonMain.includes(rawHome) ? rawHome : nonMain[0]!
  return renderPromptTemplate(PROMPT_FRAGMENTS.runtime.workerChannels, {
    channels: nonMain.map((ch) => `#${ch}`).join(', '),
    homeChannel,
  })
}

function buildRuntimeText(
  publicRole: SwarmPublicRole,
  capabilities: PromptCapabilities,
  options: BuildSystemPromptOptions,
): string {
  const { runtime } = PROMPT_FRAGMENTS
  const parts: string[] = []

  if (publicRole !== 'coordinator' || options.name !== 'coordinator') {
    parts.push(
      renderPromptTemplate(runtime.member, {
        name: options.name,
        role: publicRole,
      }),
    )
  }

  if (publicRole === 'verifier' && options.confinement === 'unverified') {
    parts.push(
      'Confinement status: **unverified** — read-only sandbox could not be confirmed; shell and terminal tools are restricted. Perform read-only inspection only and report blockers.',
    )
  }

  if (
    options.workspace !== undefined &&
    options.workspace !== null &&
    options.workspace.kind !== 'inherit' &&
    publicRole !== 'verifier'
  ) {
    parts.push(
      renderPromptTemplate(runtime.workspace, {
        workspaceKind: options.workspace.kind,
        workspacePath: options.workspace.path,
      }),
    )
  }

  if (publicRole === 'narrator') {
    if (options.overviewFile !== undefined && options.overviewFile.length > 0) {
      parts.push(
        renderPromptTemplate(PROMPT_FRAGMENTS.runtime.narrator, {
          overviewFile: options.overviewFile,
          name: options.name,
        }),
      )
    } else {
      parts.push(
        `Treat only coordinator posts starting with \`@${options.name} user feedback:\` (or \`@${options.name} user feedback (default):\`) as UI instructions.`,
      )
    }
  }

  const workerChannels = renderWorkerChannelsParagraph(publicRole, capabilities, options)
  if (workerChannels !== null) {
    parts.push(workerChannels)
  }

  return joinMarkdownFragments(parts)
}

export function assembleSystemPrompt(options: BuildSystemPromptOptions): AssembledSystemPrompt {
  const effectiveRole = resolveEffectiveRole({ name: options.name, role: options.role })
  const publicRole = resolvePublicRole({
    name: options.name,
    role: options.role,
    duty: options.duty,
  })
  const variant = normalizePromptVariant(options.variant)
  const capabilities = resolveCapabilities(options.capabilities)
  const protocolRaw = joinMarkdownFragments(
    selectProtocolFragments(publicRole, variant, capabilities),
  )
  const protocolText = renderPromptTemplate(protocolRaw, {})
  const runtimeText = buildRuntimeText(publicRole, capabilities, options)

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
    publicRole,
    variant,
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
