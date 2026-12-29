import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  applyMemberLifecycleTransition,
  canSwitchMemberModel,
  deriveForkSourceState,
  deriveMemberState,
  evaluateMemberPostWake,
  formatMemberParkedOn,
  getRoleCapabilities,
  isAuxiliaryMember,
  isCoordinatorMember,
  isLegacyInactiveStatus,
  isMemberStarting,
  isMemberWakeBlocked,
  isNarratorMember,
  isVerifierName,
  memberWorkspacesOf,
  normalizeLegacyMemberRole,
  normalizeMemberPhase,
  normalizeMemberStatus,
  parseCanonicalMemberRole,
  resolveEffectiveRole,
  ROLE_CAPABILITIES,
  type ForkNoticeOptions,
  type ForkSourceState,
  type SwarmMemberRecord,
  type SwarmMemberRole,
} from '@shared'

describe('member roles and transitions', () => {
  it('defines wake, post and model permissions for each role', () => {
    expect(ROLE_CAPABILITIES.coordinator.coalescesWakes).toBe(true)
    expect(ROLE_CAPABILITIES.narrator.canPostMessage).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.wakeableAfterFinish).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.stoppedOnFinish).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.monitor.canSwitchManagedModels).toBe(false)
    expect(ROLE_CAPABILITIES.narrator.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.narrator.canSwitchManagedModels).toBe(false)
    expect(ROLE_CAPABILITIES.worker.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.worker.canSwitchManagedModels).toBe(true)
    expect(ROLE_CAPABILITIES.coordinator.canSwitchOwnModel).toBe(true)
    expect(ROLE_CAPABILITIES.coordinator.canSwitchManagedModels).toBe(true)
  })

  it('distinguishes switching the current model from managing another member', () => {
    expect(
      canSwitchMemberModel(
        { name: 'coordinator', role: 'coordinator' },
        { name: 'worker-1', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'worker-1', role: 'worker' },
        { name: 'worker-1', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'worker-1', role: 'worker' },
        { name: 'helper-1', added_by: 'worker-1' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'worker-1', role: 'worker' },
        { name: 'worker-2', added_by: 'coordinator' },
      ),
    ).toBe(false)
    expect(
      canSwitchMemberModel(
        { name: 'monitor', role: 'monitor' },
        { name: 'monitor', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'monitor', role: 'monitor' },
        { name: 'worker-1', added_by: 'monitor' },
      ),
    ).toBe(false)
    expect(
      canSwitchMemberModel(
        { name: 'narrator', role: 'narrator' },
        { name: 'narrator', added_by: 'coordinator' },
      ),
    ).toBe(true)
    expect(
      canSwitchMemberModel(
        { name: 'narrator', role: 'narrator' },
        { name: 'worker-1', added_by: 'narrator' },
      ),
    ).toBe(false)
  })

  it('resolves auxiliary names without granting a role to verifier handles', () => {
    expect(resolveEffectiveRole({ name: 'narrator', role: 'worker' })).toBe('narrator')
    expect(resolveEffectiveRole({ name: 'narrator-2', role: 'worker' })).toBe('narrator')
    expect(resolveEffectiveRole({ name: 'monitor-1', role: 'worker' })).toBe('monitor')
    expect(resolveEffectiveRole({ name: 'coordinator', role: 'coordinator' })).toBe('coordinator')
    expect(resolveEffectiveRole({ name: 'verifier', role: 'worker' })).toBe('worker')
    expect(resolveEffectiveRole({ name: 'verifier-2', role: 'worker' })).toBe('worker')
    expect(
      resolveEffectiveRole({ name: 'reviewer', role: 'verifier' as unknown as SwarmMemberRole }),
    ).toBe('worker')

    expect(isVerifierName('verifier')).toBe(true)
    expect(isVerifierName('verifier-1')).toBe(true)
    expect(isVerifierName('verifier-12')).toBe(true)
    expect(isVerifierName('verifier-foo')).toBe(false)
    expect(isVerifierName('alpha-verifier')).toBe(false)
    expect(isVerifierName('verifier2')).toBe(false)
    expect(isVerifierName('reviewer')).toBe(false)
    expect(isNarratorMember({ name: 'narrator', role: 'worker' })).toBe(true)
    expect(isCoordinatorMember({ name: 'coordinator', role: 'coordinator' })).toBe(true)
    expect(isCoordinatorMember({ name: 'alpha', role: 'worker' })).toBe(false)
    expect(isCoordinatorMember(null)).toBe(false)
    expect(isAuxiliaryMember({ name: 'monitor', role: 'worker' })).toBe(true)
    expect(isAuxiliaryMember({ name: 'alpha', role: 'worker' })).toBe(false)
    expect(getRoleCapabilities({ name: 'narrator', role: 'worker' }).canPostMessage).toBe(false)
  })

  it('rejects unknown native roles and downgrades the legacy verifier role', () => {
    expect(parseCanonicalMemberRole('coordinator')).toBe('coordinator')
    expect(parseCanonicalMemberRole('worker')).toBe('worker')
    expect(parseCanonicalMemberRole('monitor')).toBe('monitor')
    expect(parseCanonicalMemberRole('narrator')).toBe('narrator')
    expect(() => parseCanonicalMemberRole('verifier')).toThrow(/invalid swarm member role/i)
    expect(() => parseCanonicalMemberRole('admin')).toThrow(/invalid swarm member role/i)
    expect(normalizeLegacyMemberRole('verifier')).toBe('worker')
    expect(normalizeLegacyMemberRole(undefined)).toBe('worker')
    expect(normalizeLegacyMemberRole('monitor')).toBe('monitor')
    expect(() => normalizeLegacyMemberRole('admin')).toThrow(/invalid swarm member role/i)
  })

  it('normalizes retired inactive statuses and defaults unknown statuses to starting', () => {
    expect(normalizeMemberStatus('working')).toBe('working')
    expect(normalizeMemberStatus('inactive')).toBe('waiting')
    expect(normalizeMemberStatus('failed')).toBe('waiting')
    expect(normalizeMemberStatus('unknown')).toBe('starting')
    expect(isLegacyInactiveStatus('inactive')).toBe(true)
    expect(isLegacyInactiveStatus('failed')).toBe(true)
    expect(isLegacyInactiveStatus('waiting')).toBe(false)
    expect(normalizeMemberPhase('paused')).toBe('paused')
    expect(normalizeMemberPhase('unknown-legacy')).toBe('starting')
  })

  it('falls back to the primary workspace when the workspace list is empty', () => {
    const primaryWs = { kind: 'share' as const, path: '/tmp/ws1', owned: true }
    const secondaryWs = { kind: 'branch' as const, path: '/tmp/ws2', owned: true }
    expect(
      memberWorkspacesOf({ workspace: primaryWs, workspaces: [primaryWs, secondaryWs] }),
    ).toEqual([primaryWs, secondaryWs])
    expect(memberWorkspacesOf({ workspace: primaryWs, workspaces: [] })).toEqual([primaryWs])
    expect(memberWorkspacesOf({ workspace: null })).toEqual([])
  })

  const baseMember: SwarmMemberRecord = {
    name: 'alpha',
    role: 'worker',
    conversation_id: 'conv-alpha',
    model: 'mock-fast',
    desired_state: '',
    desired_model: 'mock-fast',
    applied_model: 'mock-fast',
    phase: 'starting',
    wake_mode: 'mentions',
    wait_since: 0,
    last_read_seq: 1,
    last_nudged_seq: 0,
    last_park_blocked_seq: 0,
    killed: false,
    added_by: 'coordinator',
    channels: [],
    status: 'starting',
    paused: false,
    finished: false,
    fork_of: null,
    workspace: null,
    boardToolsUnlocked: true,
    step_count: 0,
    created_at: '2026-12-10T00:00:00.000Z',
    updated_at: '2026-12-10T00:00:00.000Z',
  }

  const coord: SwarmMemberRecord = {
    ...baseMember,
    name: 'coordinator',
    role: 'coordinator',
    boardToolsUnlocked: false,
    board_tools_unlock_pending: true,
  }

  function parkForMentions() {
    return applyMemberLifecycleTransition(baseMember, {
      type: 'park',
      since: 3,
      mentionsOnly: true,
    })
  }

  it('keeps a member working when parking is blocked', () => {
    const blockedPark = applyMemberLifecycleTransition(
      { ...baseMember, status: 'working', phase: 'running', wake_mode: 'working' },
      { type: 'block_park' },
    )
    expect(blockedPark.patch).toEqual({
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
    })
  })

  it('records the mentions-only cursor when parking a member', () => {
    const parked = parkForMentions()
    expect(parked.patch).toEqual({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 3,
      paused: false,
    })
    const parkedMember: SwarmMemberRecord = { ...baseMember, ...parked.patch }
    expect(deriveMemberState(parkedMember)).toBe('waiting')
    expect(formatMemberParkedOn(parkedMember)).toBe('mentions after #3')
  })

  it('filters control, self and unrelated posts before waking a paused member', () => {
    const parkedMember: SwarmMemberRecord = { ...baseMember, ...parkForMentions().patch }
    const paused = applyMemberLifecycleTransition(parkedMember, {
      type: 'set_paused',
      paused: true,
      waitSince: 4,
    })
    expect(paused.patch.phase).toBe('paused')
    expect(paused.patch.paused).toBe(true)
    const pausedMember: SwarmMemberRecord = { ...parkedMember, ...paused.patch }

    const pausedConcernsArgs: boolean[] = []
    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 5, agent: 'coordinator', text: 'control', control: { op: 'create' } },
        {
          concernsMember: () => true,
        },
      ),
    ).toEqual({ action: 'ignore' })

    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 6, agent: 'alpha', text: 'self post' },
        {
          concernsMember: () => true,
        },
      ),
    ).toEqual({ action: 'self_read', seq: 6 })

    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 7, agent: 'coordinator', text: 'foreign unaddressed post' },
        {
          concernsMember: (mentionsOnly) => {
            pausedConcernsArgs.push(mentionsOnly)
            return false
          },
        },
      ),
    ).toEqual({ action: 'ignore' })

    expect(
      evaluateMemberPostWake(
        pausedMember,
        false,
        { seq: 8, agent: 'coordinator', text: '@alpha cross-channel ping' },
        {
          concernsMember: (mentionsOnly) => {
            pausedConcernsArgs.push(mentionsOnly)
            return true
          },
        },
      ),
    ).toEqual({ action: 'schedule_wake', reason: 'board_moved', triggerSeq: 8 })
    expect(pausedConcernsArgs).toEqual([true, true])
  })

  it('reports a pending unlock only on the first turn that unlocks tools', () => {
    const unlocked = applyMemberLifecycleTransition(coord, { type: 'start_turn' })
    expect(unlocked.unlockedBoardTools).toBe(true)
    expect(unlocked.patch.boardToolsUnlocked).toBe(true)
    expect(unlocked.patch.board_tools_unlock_pending).toBe(false)
    expect(unlocked.patch.phase).toBe('running')
    const alreadyUnlocked = applyMemberLifecycleTransition(
      { ...coord, boardToolsUnlocked: true, board_tools_unlock_pending: true },
      { type: 'start_turn' },
    )
    expect(alreadyUnlocked.unlockedBoardTools).toBe(false)
    expect(alreadyUnlocked.patch.board_tools_unlock_pending).toBe(false)
  })

  it('reports an explicit board tool unlock only once', () => {
    const directUnlock = applyMemberLifecycleTransition(
      { ...coord, boardToolsUnlocked: false, board_tools_unlock_pending: true },
      { type: 'unlock_board_tools' },
    )
    expect(directUnlock.unlockedBoardTools).toBe(true)
    expect(directUnlock.patch).toEqual({
      boardToolsUnlocked: true,
      board_tools_unlock_pending: false,
    })
    const repeated = applyMemberLifecycleTransition(
      { ...coord, ...directUnlock.patch },
      { type: 'unlock_board_tools' },
    )
    expect(repeated).toEqual({
      unlockedBoardTools: false,
      patch: { boardToolsUnlocked: true, board_tools_unlock_pending: false },
    })
  })

  it('reopens a finished coordinator with the replacement model', () => {
    const finished = applyMemberLifecycleTransition(coord, { type: 'finish', waitSince: 9 })
    expect(finished.patch.phase).toBe('done')
    expect(finished.patch.finished).toBe(true)

    const reopened = applyMemberLifecycleTransition(
      { ...coord, ...finished.patch },
      { type: 'reopen', model: 'mock-backup' },
    )
    expect(reopened.patch.phase).toBe('running')
    expect(reopened.patch.finished).toBe(false)
    expect(reopened.patch.model).toBe('mock-backup')
  })

  it('rejects waking a killed member', () => {
    const killed = applyMemberLifecycleTransition(baseMember, { type: 'kill' })
    expect(killed.patch.phase).toBe('killed')
    expect(() =>
      applyMemberLifecycleTransition({ ...baseMember, ...killed.patch }, { type: 'wake' }),
    ).toThrow(/killed/)
  })

  it('keeps only narrators wakeable after board completion', () => {
    const narratorByName: SwarmMemberRecord = {
      ...baseMember,
      name: 'narrator',
      role: 'worker',
    }
    expect(isMemberWakeBlocked(narratorByName, true)).toBe(false)
    expect(isMemberWakeBlocked(baseMember, true)).toBe(true)
  })

  it('classifies starting and parked forks as active, distinct from stopped or killed forks', () => {
    const parkedMember: SwarmMemberRecord = { ...baseMember, ...parkForMentions().patch }
    const killed = applyMemberLifecycleTransition(baseMember, { type: 'kill' })
    expect(isMemberStarting(baseMember)).toBe(true)
    expect(deriveForkSourceState(baseMember)).toBe('active')
    expect(isMemberStarting(parkedMember)).toBe(false)
    expect(deriveForkSourceState(parkedMember)).toBe('active')
    const stoppedMember: SwarmMemberRecord = { ...baseMember, status: 'stopped', phase: 'stopped' }
    expect(isMemberStarting(stoppedMember)).toBe(false)
    expect(deriveForkSourceState(stoppedMember)).toBe('stopped')
    const killedMember: SwarmMemberRecord = { ...baseMember, ...killed.patch }
    expect(isMemberStarting(killedMember)).toBe(false)
    expect(deriveForkSourceState(killedMember)).toBe('killed')
    expectTypeOf<ForkSourceState>().toEqualTypeOf<'active' | 'stopped' | 'killed'>()
    expectTypeOf<ForkNoticeOptions>().not.toBeNever()
  })
})
