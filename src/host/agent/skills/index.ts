import type { SwarmMonitorMode, SwarmPromptVariant, SwarmPublicRole } from '@shared'
import swarmNarratorSchemaMd from './swarm-narrator-schema/SKILL.md'
import swarmOpsMd from './swarm-ops/SKILL.md'
import swarmWorkerOpsMd from './swarm-worker-ops/SKILL.md'

export interface SwarmScopedSkillDefinition {
  readonly name: string
  readonly description: string
  readonly content: string
  readonly source: 'bundled'
  readonly invocation: {
    readonly modelInvocable: true
    readonly userInvocable: false
  }
}

interface ParsedSkill {
  readonly name: string
  readonly description: string
  readonly content: string
}

function parseSkill(raw: string): ParsedSkill {
  const match = /^---\n([\s\S]*?)\n---\n+([\s\S]*)$/.exec(raw.replaceAll('\r\n', '\n').trim())
  if (!match) throw new Error('Invalid SKILL.md frontmatter')
  let name = ''
  let description = ''
  for (const line of (match[1] ?? '').split('\n')) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const k = line.slice(0, idx).trim()
    const v = line.slice(idx + 1).trim()
    if (k === 'name') name = v
    else if (k === 'description') description = v
  }
  const content = (match[2] ?? '').trim()
  if (!name || !description || !content) throw new Error('Incomplete SKILL.md')
  return { name, description, content }
}

function makeSkill(
  parsed: ParsedSkill,
  omitHeadings: readonly string[] = [],
): SwarmScopedSkillDefinition {
  let content = parsed.content
  for (const heading of omitHeadings) {
    const esc = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    content = content.replace(new RegExp(`(?:^|\\n)${esc}\\n[\\s\\S]*?(?=\\n## |$)`, 'g'), '')
  }
  return {
    name: parsed.name,
    description: parsed.description,
    content: content.replace(/\n{3,}/g, '\n\n').trim(),
    source: 'bundled',
    invocation: { modelInvocable: true, userInvocable: false },
  }
}

const OPS = parseSkill(swarmOpsMd)
const WORKER_OPS = parseSkill(swarmWorkerOpsMd)
const NARRATOR_SCHEMA = parseSkill(swarmNarratorSchemaMd)

export const BUILTIN_SWARM_SKILL_NAMES = [OPS.name, WORKER_OPS.name, NARRATOR_SCHEMA.name] as const

export function skillsForPublicRole(
  publicRole: SwarmPublicRole,
  options?: {
    readonly variant?: SwarmPromptVariant | undefined
    readonly channels?: boolean | undefined
    readonly monitor?: boolean | undefined
    readonly monitorMode?: SwarmMonitorMode | undefined
    readonly narrator?: boolean | undefined
  },
): readonly SwarmScopedSkillDefinition[] {
  const ch = options?.channels ?? true
  const mon =
    (options?.monitor ?? true) &&
    (options?.monitorMode === undefined || options.monitorMode === 'active')
  const nar = options?.narrator ?? true
  if (publicRole === 'coordinator') {
    return [
      makeSkill(OPS, [
        ...(ch ? [] : ['## Swarm Channels']),
        ...(mon ? [] : ['## Swarm Monitor (Active Mode)']),
        ...(nar ? [] : ['## Swarm Narrator']),
      ]),
    ]
  }
  if (publicRole === 'worker') return [makeSkill(WORKER_OPS, ch ? [] : ['## Swarm Channels'])]
  if (publicRole === 'narrator') {
    return [makeSkill(NARRATOR_SCHEMA, ch ? [] : ['## Channel Visibility (Observer)'])]
  }
  return []
}
