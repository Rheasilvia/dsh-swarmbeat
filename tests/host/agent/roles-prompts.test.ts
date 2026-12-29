import { describe, expect, it } from 'vitest'
import { SWARM_PROMPT_VARIANTS } from '@shared'
import { assembleSystemPrompt, skillsForPublicRole } from '@host/agent'
import { buildSwarmToolsForMember } from '@host'
import type { SwarmOrchestrator } from '@host/swarm'

const NOOP_EXEC = (async () => ({ ok: true })) as unknown as SwarmOrchestrator['executeTool']

const PUBLIC_IDENTITIES = [
  { publicRole: 'coordinator', role: 'coordinator', name: 'coordinator' },
  { publicRole: 'worker', role: 'worker', name: 'api-owner' },
  { publicRole: 'verifier', role: 'worker', duty: 'verifier', name: 'api-reviewer' },
  { publicRole: 'monitor', role: 'monitor', name: 'team-watch' },
  { publicRole: 'narrator', role: 'narrator', name: 'progress-reporter' },
] as const

const CONTEXT_LIMITS = {
  coordinator: {
    base: [2261, 2261, 4128],
    coordination: [2403, 2403, 4270],
    sizing: [1990, 1990, 3857],
    tools: 7943,
    withCatalog: 8233,
  },
  worker: {
    base: [890, 1004, 2182],
    coordination: [920, 1034, 2212],
    sizing: [1022, 1136, 2314],
    tools: 5786,
    withCatalog: 6041,
  },
  verifier: {
    base: [697, 816, 816],
    coordination: [697, 816, 816],
    sizing: [697, 816, 816],
    tools: 4034,
    withCatalog: 4189,
  },
  monitor: {
    base: [1064, 1180, 1180],
    coordination: [1064, 1180, 1180],
    sizing: [1064, 1180, 1180],
    tools: 2796,
    withCatalog: 2920,
  },
  narrator: {
    base: [385, 763, 3530],
    coordination: [385, 763, 3530],
    sizing: [385, 763, 3530],
    tools: 2591,
    withCatalog: 2785,
  },
} as const

function roleContext(
  identity: (typeof PUBLIC_IDENTITIES)[number],
  variant: (typeof SWARM_PROMPT_VARIANTS)[number],
) {
  const context = {
    ...identity,
    variant,
    workspace: { kind: 'inherit' as const, path: '/tmp/ws' },
    ...(identity.publicRole === 'narrator' ? { overviewFile: '/tmp/ws-a/view.json' } : {}),
  }
  const eager = assembleSystemPrompt(context)
  const fallback = assembleSystemPrompt({ ...context, capabilities: { skills: false } })
  const toolsMap = buildSwarmToolsForMember(NOOP_EXEC, identity.name, {
    role: identity.role,
    ...('duty' in identity ? { duty: identity.duty } : {}),
    channels: true,
  })
  const definitions = Object.entries(toolsMap)
    .filter(
      ([k, t]) => t !== undefined && !(identity.publicRole === 'narrator' && k === 'post_message'),
    )
    .map(([, t]) => ({
      name: t!.name,
      description: t!.description,
      parameters: t!.parameters,
    }))
  const toolsText = JSON.stringify(definitions)
  return { eager, fallback, definitions, toolsText }
}

describe('Ticket 13 15-combo system prompts and Verifier alignment', () => {
  it.each(
    PUBLIC_IDENTITIES.flatMap((identity) =>
      SWARM_PROMPT_VARIANTS.map((variant) => ({ identity, variant, role: identity.publicRole })),
    ),
  )('keeps the $role $variant context within budget', ({ identity, variant }) => {
    const { eager, fallback, definitions, toolsText } = roleContext(identity, variant)
    const key = `${identity.publicRole}:${variant}`
    const limits = CONTEXT_LIMITS[identity.publicRole]
    const [protocolCeiling, systemCeiling, fallbackCeiling] = limits[variant]
    expect(eager.sections[0]?.text.length, key + ' static').toBeLessThanOrEqual(protocolCeiling)
    expect(eager.fullText.length, key + ' system').toBeLessThanOrEqual(systemCeiling)
    expect(fallback.fullText.length, key + ' without skill lookup').toBeLessThanOrEqual(
      fallbackCeiling,
    )
    const wrapped = JSON.stringify(
      definitions.map((tool) => ({ type: 'function', function: tool })),
    )
    const catalog = skillsForPublicRole(identity.publicRole)
      .map((s) => `- \`${s.name}\`: ${s.description}`)
      .join('\n')
    expect(wrapped.length + catalog.length, key + ' tools with catalog').toBeLessThanOrEqual(
      limits.withCatalog,
    )
    expect(toolsText.length, key + ' schemas').toBeLessThanOrEqual(limits.tools)
  })

  it('assembles all 15 public-identity x variant combinations with stable prefix and role isolation', () => {
    for (const identity of PUBLIC_IDENTITIES) {
      for (const variant of SWARM_PROMPT_VARIANTS) {
        const first = assembleSystemPrompt({
          role: identity.role,
          ...('duty' in identity ? { duty: identity.duty } : {}),
          name: identity.name,
          variant,
          capabilities: { channels: true, monitor: true, narrator: true, openBoard: false },
          workspace: { kind: 'inherit', path: '/tmp/ws-a' },
          ...(identity.publicRole === 'narrator' ? { overviewFile: '/tmp/ws-a/view.json' } : {}),
        })
        const second = assembleSystemPrompt({
          role: identity.role,
          ...('duty' in identity ? { duty: identity.duty } : {}),
          name: identity.publicRole === 'coordinator' ? 'coordinator' : `${identity.name}-alt`,
          variant,
          capabilities: { channels: true, monitor: true, narrator: true, openBoard: false },
          workspace: { kind: 'share', path: '/tmp/ws-b' },
          ...(identity.publicRole === 'narrator' ? { overviewFile: '/tmp/ws-b/view.json' } : {}),
        })

        const key = `${identity.publicRole}:${variant}`
        expect(first.sections[0]?.name, key).toBe('agy-swarm:protocol')
        expect(first.sections[0]?.orderOffset, key).toBe(0)
        expect(first.sections[0]?.text, `${key} static prefix`).toBe(second.sections[0]?.text)
        expect(first.fullText, `${key} unresolved placeholder`).not.toMatch(/\{\{[^}]+\}\}/)

        const protocol = first.sections[0]?.text
        const { eager, fallback, toolsText } = roleContext(identity, variant)
        for (const prompt of [eager, first, second]) {
          expect(prompt.fullText, key).not.toMatch(
            /\b(?:swarm(?:_\w+)?|read_board|post_message|stage_artifact|skill)\s*\{/i,
          )
        }
        for (const prompt of [first, second, fallback]) {
          expect(prompt.fullText, key).not.toMatch(
            /\b(?:to|paths)\s*:\s*\[|group:dev|requires `to`/,
          )
        }
        const surface = `${protocol}\n${toolsText}`
        if (identity.publicRole === 'worker') {
          expect(protocol, key).toMatch(/downstream callers.*maintenance costs/i)
          expect(protocol, key).toMatch(/simpler.*risks/i)
          expect(surface, key).toMatch(
            /ordinary work[\s\S]{0,80}independent review[\s\S]{0,80}submit/i,
          )
          expect(surface, key).toMatch(/reviewer[\s\S]{0,40}submission/i)
          expect(surface, key).toMatch(/artifact_id.*revision/i)
          expect(surface, key).not.toContain('action:"verdict"')
        }
        if (identity.publicRole === 'monitor' || identity.publicRole === 'narrator') {
          expect(surface, key).not.toMatch(/action:"(?:submit|verdict|assign_reviewer)"/)
        }
        if (identity.publicRole === 'verifier') {
          expect(protocol, key).toMatch(/disprove.*counterexamples?.*affected callers/i)
          expect(protocol, key).toMatch(/read-only/i)
          expect(protocol, key).toMatch(/never write scripts|do not write scripts/i)
          expect(protocol, key).toMatch(/missing tests.*rerun/i)
          expect(protocol, key).toMatch(/expected[\s\S]{0,20}observed[\s\S]{0,40}untested risks/i)
          expect(protocol, key).toMatch(/untested risks to the owner/i)
          expect(surface, key).toMatch(/assigned[\s\S]{0,20}reviewer/i)
          expect(surface, key).toMatch(/owners?[\s\S]{0,40}`?submit`?/i)
          expect(protocol, key).toMatch(/unowned tasks to the coordinator/i)
          expect(surface, key).toMatch(/confinement/i)
          expect(protocol, key).not.toContain('action:"submit"')
          expect(protocol, key).toMatch(/in memory/i)
          expect(protocol, key).toMatch(/browser/i)
          expect(first.publicRole, key).toBe('verifier')
          expect(first.sections[0]?.text, key).toContain('# You are the independent verifier')
          expect(first.sections[0]?.text, key).not.toContain('# You are a swarm worker')
          expect(surface, key).not.toContain('stage_artifact')
          expect(protocol, key).not.toContain('spawn helpers')
          expect(surface, key).toContain('verdict')
          expect(surface, key).toContain('submission_id')
          expect(surface, key).toContain('decision')
          expect(first.sections[0]?.text, key).not.toContain('api-reviewer')
          expect(first.sections[0]?.text, key).not.toContain('/tmp/ws-a')
          expect(first.sections[1]?.name, key).toBe('agy-swarm:runtime')
          expect(first.sections[1]?.orderOffset, key).toBe(1)
          expect(first.sections[1]?.text, key).toContain('@api-reviewer')
          expect(first.sections[1]?.text, key).toContain('`verifier`')
          expect(first.sections[1]?.text, key).not.toContain('effective role: `worker`')
        }
      }
    }
  })

  it('surfaces unverified confinement status in runtime section without mutating cached protocol prefix', () => {
    const verified = assembleSystemPrompt({
      role: 'worker',
      duty: 'verifier',
      confinement: 'verified',
      name: 'api-reviewer',
    })
    const unverified = assembleSystemPrompt({
      role: 'worker',
      duty: 'verifier',
      confinement: 'unverified',
      name: 'api-reviewer',
    })

    expect(verified.sections[0]?.text).toBe(unverified.sections[0]?.text)
    expect(unverified.sections[1]?.text).toMatch(/unverified/i)
    expect(verified.sections[1]?.text ?? '').not.toMatch(/unverified/i)
  })

  it('injects custom narrator feedback handle into runtime section without mutating static cache prefix', () => {
    const first = assembleSystemPrompt({
      role: 'narrator',
      name: 'progress-reporter',
      overviewFile: '/tmp/ws/view.json',
    })
    const second = assembleSystemPrompt({
      role: 'narrator',
      name: 'summary-bot',
      overviewFile: '/tmp/ws-2/view.json',
    })
    expect(first.sections[0]?.text).toBe(second.sections[0]?.text)
    expect(first.fullText).not.toContain('@narrator user feedback:')
    expect(first.sections[1]?.text).toContain('@progress-reporter user feedback:')
    expect(second.sections[1]?.text).toContain('@summary-bot user feedback:')
  })
})
