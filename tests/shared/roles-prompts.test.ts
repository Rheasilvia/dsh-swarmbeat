import { describe, expect, it } from 'vitest'
import { SWARM_PROMPT_VARIANTS } from '@shared'
import { assembleSystemPrompt } from '@shared/prompts'

const PUBLIC_IDENTITIES = [
  { publicRole: 'coordinator', role: 'coordinator', name: 'coordinator' },
  { publicRole: 'worker', role: 'worker', name: 'api-owner' },
  { publicRole: 'verifier', role: 'worker', duty: 'verifier', name: 'api-reviewer' },
  { publicRole: 'monitor', role: 'monitor', name: 'team-watch' },
  { publicRole: 'narrator', role: 'narrator', name: 'progress-reporter' },
] as const

describe('Ticket 13 15-combo system prompts and Verifier alignment', () => {
  it('assembles all 15 public-identity x variant combinations with stable prefix and zero leaks', () => {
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
        if (identity.publicRole === 'worker') {
          expect(protocol, key).toMatch(/downstream callers.*user-visible.*maintenance costs/i)
          expect(protocol, key).toMatch(/simpler approach.*risks before.*costly change/i)
          expect(protocol, key).toMatch(/ordinary work.*done.*independent review.*submit/i)
          expect(protocol, key).toMatch(/mention the reviewer.*submission ID/i)
          expect(protocol, key).toMatch(/artifact_id.*revision.*republish/i)
          expect(protocol, key).not.toContain('task_op:"verdict"')
        }
        if (identity.publicRole === 'monitor' || identity.publicRole === 'narrator') {
          expect(protocol, key).not.toMatch(/task_op:"(?:submit|verdict|assign_reviewer)"/)
        }
        if (identity.publicRole === 'verifier') {
          expect(protocol, key).toMatch(/disprove.*counterexample.*affected callers/i)
          expect(protocol, key).toMatch(/read-only.*do not write scripts or export files/i)
          expect(protocol, key).toMatch(/author.*missing tests.*rerun them yourself/i)
          expect(protocol, key).toMatch(/actually ran.*expected and observed.*untested risks/i)
          expect(protocol, key).toMatch(/mention the author by `@name`.*defects/i)
          expect(protocol, key).toMatch(/recheck after fixes.*assigned to you as reviewer/i)
          expect(protocol, key).toMatch(/no active submission.*owner.*submit/i)
          expect(protocol, key).toMatch(/unowned.*coordinator.*worker/i)
          expect(protocol, key).toMatch(/never while confinement is unverified/i)
          expect(protocol, key).not.toContain('task_op:"submit"')
          expect(protocol, key).toMatch(
            /in memory.*never request write permissions.*shared browser.*concise evidence.*independently check/i,
          )
          expect(first.publicRole, key).toBe('verifier')
          expect(first.sections[0]?.text, key).toContain('# You are the independent verifier')
          expect(first.sections[0]?.text, key).not.toContain('# You are a swarm worker')
          expect(first.sections[0]?.text, key).not.toContain('stage_artifact')
          expect(first.sections[0]?.text, key).not.toContain('spawn helpers')
          expect(first.sections[0]?.text, key).toContain('task_op:"verdict"')
          expect(first.sections[0]?.text, key).toContain('submission_id')
          expect(first.sections[0]?.text, key).toContain('decision')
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
