import { describe, expect, it } from 'vitest'
import { SWARM_PROMPT_VARIANTS } from '@shared'
import { assembleSystemPrompt } from '@host/agent'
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

describe('Ticket 13 15-combo system prompts and Verifier alignment', () => {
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
        const toolsMap = buildSwarmToolsForMember(NOOP_EXEC, identity.name, {
          role: identity.role,
          ...('duty' in identity ? { duty: identity.duty } : {}),
          channels: true,
        })
        const toolsText = JSON.stringify(
          Object.entries(toolsMap)
            .filter(
              ([k, t]) =>
                t !== undefined && !(identity.publicRole === 'narrator' && k === 'post_message'),
            )
            .map(([, t]) => ({
              name: t!.name,
              description: t!.description,
              parameters: t!.parameters,
            })),
        )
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
          expect(protocol, key).toMatch(/`@name`.*defects|defects.*`@name`/i)
          expect(surface, key).toMatch(/assigned[\s\S]{0,20}reviewer/i)
          expect(surface, key).toMatch(/owners?[\s\S]{0,40}`?submit`?/i)
          expect(protocol, key).toMatch(
            /unowned[\s\S]{0,40}@coordinator|@coordinator[\s\S]{0,40}unowned/i,
          )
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
