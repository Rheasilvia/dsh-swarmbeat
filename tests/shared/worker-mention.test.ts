import { describe, expect, it } from 'vitest'
import {
  extractDshSessionReferenceIds,
  extractPlainWorkerMentions,
  isUserTellPost,
  isWorkerMentionCandidate,
  isWorkerTellCandidate,
  parseTellCommandInput,
  selectMentionableMembers,
  selectTellableMembers,
  SWARM_USER_TELL_PREFIX,
  SWARM_WORKER_CARD_MAX_REFS,
  type MentionableMemberInput,
} from '@shared'

const SAMPLE_MEMBERS: readonly MentionableMemberInput[] = [
  { name: 'coordinator', role: 'coordinator', state: 'working', killed: false },
  { name: 'narrator', role: 'narrator', state: 'waiting', killed: false },
  { name: 'monitor', role: 'monitor', state: 'waiting', killed: false },
  { name: 'stopped-b', role: 'worker', state: 'stopped', killed: false },
  { name: 'waiting-a', role: 'worker', state: 'waiting', killed: false },
  { name: 'working-z', role: 'worker', state: 'working', killed: false },
  { name: 'verifier', role: 'worker', duty: 'verifier', state: 'working', killed: false },
  { name: 'paused-w', role: 'worker', state: 'waiting', killed: false, pauseState: 'paused' },
  { name: 'retired-w', role: 'worker', state: 'stopped', killed: false, retired: true },
  { name: 'killed-w', role: 'worker', state: 'killed', killed: true },
]

describe('worker mention and tell helpers', () => {
  it('filters and orders mentionable members with active first, stopped below, and hides killed/retired/auxiliary', () => {
    const names = selectMentionableMembers(SAMPLE_MEMBERS).map((m) => m.name)
    expect(names).toEqual(['verifier', 'working-z', 'paused-w', 'waiting-a', 'stopped-b'])
    expect(isWorkerMentionCandidate(SAMPLE_MEMBERS[0]!)).toBe(false)
    expect(isWorkerMentionCandidate(SAMPLE_MEMBERS[1]!)).toBe(false)
    expect(isWorkerMentionCandidate(SAMPLE_MEMBERS[2]!)).toBe(false)
    expect(isWorkerMentionCandidate(SAMPLE_MEMBERS[8]!)).toBe(false)
    expect(isWorkerMentionCandidate(SAMPLE_MEMBERS[9]!)).toBe(false)
  })

  it('filters tellable members by excluding manually paused workers as well', () => {
    const names = selectTellableMembers(SAMPLE_MEMBERS).map((m) => m.name)
    expect(names).toEqual(['verifier', 'working-z', 'waiting-a', 'stopped-b'])
    expect(isWorkerTellCandidate(SAMPLE_MEMBERS[7]!)).toBe(false)
  })

  it('parses /tell input with or without leading @ and rejects incomplete forms', () => {
    expect(parseTellCommandInput('fix-worker add retry test')).toEqual({
      target: 'fix-worker',
      message: 'add retry test',
    })
    expect(parseTellCommandInput('  @Fix-Worker   run   checks  ')).toEqual({
      target: 'fix-worker',
      message: 'run   checks',
    })
    expect(parseTellCommandInput('')).toBeNull()
    expect(parseTellCommandInput('fix-worker')).toBeNull()
    expect(parseTellCommandInput('fix-worker   ')).toBeNull()
    expect(parseTellCommandInput('@   hello')).toBeNull()
  })

  it('extracts plain @worker mentions in order, handles CJK adjacency, and skips code and dsh-session links', () => {
    const roster = ['fix-worker', 'verifier', 'alpha', 'beta']
    expect(
      extractPlainWorkerMentions('@fix-worker刚才改了什么，对比@verifier的结论', roster),
    ).toEqual(['fix-worker', 'verifier'])
    expect(
      extractPlainWorkerMentions(
        'ignore `@fix-worker` and\n```\n@verifier\n```\nand @[alpha](dsh-session:abc) but keep @beta',
        roster,
      ),
    ).toEqual(['beta'])
    expect(extractPlainWorkerMentions('email user@alpha.com or path/@beta', roster)).toEqual([])
    expect(
      extractPlainWorkerMentions('@beta @alpha @verifier @fix-worker @beta', roster, 3),
    ).toEqual(['beta', 'alpha', 'verifier'])
  })

  it('skips directory paths and escaped-bracket markdown links, decodes dsh-session URIs, and honors default maxRefs of 8', () => {
    expect(SWARM_WORKER_CARD_MAX_REFS).toBe(8)
    expect(SWARM_USER_TELL_PREFIX).toBe('[user] ')

    const nineWorkers = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7', 'w8', 'w9']
    expect(extractPlainWorkerMentions('@w1 @w2 @w3 @w4 @w5 @w6 @w7 @w8 @w9', nineWorkers)).toEqual([
      'w1',
      'w2',
      'w3',
      'w4',
      'w5',
      'w6',
      'w7',
      'w8',
    ])

    const encodedFix = Buffer.from(JSON.stringify('child-fix-1'), 'utf8').toString('base64url')
    const encodedVer = Buffer.from(JSON.stringify('child-ver-2'), 'utf8').toString('base64url')
    expect(
      extractPlainWorkerMentions(
        `Inspect @verifier/ and @verifier/-case.ts and @[[bug\\] @fix-worker](dsh-session:${encodedFix}) but ask @alpha`,
        ['fix-worker', 'verifier', 'alpha'],
      ),
    ).toEqual(['alpha'])

    expect([
      ...extractDshSessionReferenceIds(
        `@[[bug\\] @fix-worker](dsh-session:${encodedFix}) and dsh-session:${encodedVer} and dsh-session:${encodedFix} and dsh-session:not-valid`,
      ),
    ]).toEqual(['child-fix-1', 'child-ver-2'])

    expect(
      isUserTellPost({ agent: 'coordinator', text: `${SWARM_USER_TELL_PREFIX}@fix-worker check` }),
    ).toBe(true)
    expect(isUserTellPost({ agent: 'coordinator', text: '@fix-worker check' })).toBe(false)
    expect(
      isUserTellPost({ agent: 'fix-worker', text: `${SWARM_USER_TELL_PREFIX}@coordinator hi` }),
    ).toBe(false)
  })
})
