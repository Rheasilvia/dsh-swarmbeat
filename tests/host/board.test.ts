import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import type * as nodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import {
  NATIVE_MEMBER_KEYS,
  SWARM_MAX_POST_BYTES,
  SwarmGraphSnapshotSchema,
  SwarmProjectionSnapshotSchema,
  type SwarmMemberRole,
} from '@shared'
import {
  Board,
  type BoardOptions,
  inspectPersistedSwarmMemberBySession,
  RateLimiter,
  readPersistedSwarmStatus,
  resolveStageOrigin,
  stageWorkspaceOrigin,
} from '@host/board'

const createdDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-board-'))
  createdDirs.push(dir)
  return dir
}

function setupBoard(options: Pick<BoardOptions, 'rateLimiter'> = {}): {
  readonly board: Board
  readonly dir: string
} {
  const dir = makeTempDir()
  const board = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir, ...options })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: 'c0',
    status: 'waiting',
  })
  board.addMember({
    name: 'alpha',
    role: 'worker',
    conversation_id: 'c1',
    status: 'waiting',
    last_read_seq: 0,
    channels: [],
  })
  board.addMember({
    name: 'beta',
    role: 'worker',
    conversation_id: 'c2',
    status: 'waiting',
    last_read_seq: 0,
    channels: [],
  })
  return { board, dir }
}

afterEach(() => {
  for (const dir of createdDirs.splice(0, createdDirs.length)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('private Stage origins', () => {
  const legacy = () => ({ kind: 'share' as const, owned: true, path: makeTempDir() })
  const ref = { workspaceMode: 'share' } as const

  it('resolves a single live legacy root and rejects ambiguous legacy roots', () => {
    const project = makeTempDir()
    const workspace = legacy()
    const owner = { workspace, killed: false }
    const origin = resolveStageOrigin(ref, project, owner)
    expect(origin?.root).toBe(workspace.path)
    expect(origin?.workspaceIdentity).toMatch(/^[a-f0-9]{64}$/)
    expect(origin?.workspaceId).toBe(`legacy-${origin?.workspaceIdentity}`)
    expect(
      resolveStageOrigin(ref, project, { ...owner, workspaces: [workspace, legacy()] }),
    ).toBeNull()
  })

  it('rejects an unpinned reference to an identified root', () => {
    const workspace = { ...legacy(), id: 'first' }
    expect(resolveStageOrigin(ref, makeTempDir(), { workspace, killed: false })).toBeNull()
  })

  function pinned() {
    const project = makeTempDir()
    const workspace = { ...legacy(), id: 'first' }
    const owner = { workspace, killed: false }
    const origin = stageWorkspaceOrigin(workspace, project)!
    const pinnedRef = { ...ref, ...origin }
    expect(resolveStageOrigin(pinnedRef, project, owner)).toEqual({
      ...origin,
      root: workspace.path,
    })
    return { project, workspace, owner, pinnedRef }
  }

  it('rejects duplicate workspace IDs even if one root matches the original identity', () => {
    const { project, workspace, owner, pinnedRef } = pinned()
    const workspaces = [workspace, { ...legacy(), id: workspace.id }]
    expect(resolveStageOrigin(pinnedRef, project, { ...owner, workspaces })).toBeNull()
  })

  it('rejects a killed owner even when the original root still exists', () => {
    const { project, owner, pinnedRef } = pinned()
    expect(resolveStageOrigin(pinnedRef, project, { ...owner, killed: true })).toBeNull()
  })

  it('rejects a missing private root instead of resolving the project copy', () => {
    const { project, workspace, owner, pinnedRef } = pinned()
    writeFileSync(join(project, 'output.html'), 'other')
    rmSync(workspace.path, { recursive: true })
    expect(resolveStageOrigin(pinnedRef, project, owner)).toBeNull()
  })

  it('rejects a replaced private root at the same path', () => {
    const { project, workspace, owner, pinnedRef } = pinned()
    renameSync(workspace.path, join(project, 'old'))
    mkdirSync(workspace.path)
    expect(resolveStageOrigin(pinnedRef, project, owner)).toBeNull()
  })
})

describe('board package', () => {
  it('publishes receipt changes after a failed wake is retried without another post', async () => {
    const { board } = setupBoard()
    const { seq } = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha check the copy',
    })
    const observed: string[] = []
    const unsubscribe = board.onChange(() => {
      const entry = board.deliveryDetail(seq).recipients[0]!
      observed.push(`${entry.status} ${entry.read_status}`)
    })
    for (const status of ['failed', 'queued', 'admitted'] as const) {
      board.recordDeliveryOutcome({ seq, recipient: 'alpha', status, path: 'wake' })
    }
    unsubscribe()
    expect(board.head).toBe(seq)
    expect(observed).toEqual(['failed unread', 'queued unread', 'admitted unread'])
    board.close()
  })

  it('keeps an admission after a late failure and records reads per recipient', async () => {
    const { board } = setupBoard()
    const { seq } = await board.append({
      agent: 'coordinator',
      to: ['@alpha', '@beta'],
      text: 'check',
    })
    for (const status of ['admitted', 'failed'] as const)
      board.recordDeliveryOutcome({ seq, recipient: 'alpha', status, path: 'wake' })
    board.read('beta', { seqs: [seq], acknowledgeMentions: 'tool' })
    expect(board.deliveryDetail(seq).recipients).toMatchObject([
      { recipient: 'alpha', status: 'admitted', read_status: 'unread' },
      { recipient: 'beta', status: 'queued', read_status: 'read' },
    ])
    board.close()
  })

  it('preserves recipients, empty routes and explicit suppression without receipts', async () => {
    const { board, dir } = setupBoard()
    board.transitionMember('beta', { type: 'stop', waitSince: 0 })
    await board.append({ agent: 'alpha', to: ['@coordinator'], text: 'Report' })
    await board.append({ agent: 'alpha', to: [], text: '@coordinator example' })
    await board.append({ agent: 'alpha', to: ['@beta'], text: 'Request' })
    board.close()
    rmSync(join(dir, 'receipts.jsonl'))
    const reader = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir, readOnly: true })
    expect(reader.deliveryDetail(1)).toMatchObject({
      legacy: false,
      recipients: [{ recipient: 'coordinator', status: 'unknown', read_status: 'unread' }],
    })
    expect(reader.deliveryDetail(2)).toMatchObject({ legacy: false, recipients: [] })
    expect(reader.deliveryDetail(3).recipients).toMatchObject([
      { recipient: 'beta', status: 'suppressed', reason: 'no_current_collaboration' },
    ])
    reader.close()
  })

  it('only grants recovery to a direct child addressed alone in the current round', async () => {
    const { board } = setupBoard()
    board.addMember({
      name: 'child',
      role: 'worker',
      added_by: 'alpha',
      status: 'stopped',
      phase: 'stopped',
    })
    const target = async (to: string[]) => {
      const { seq } = await board.append({ agent: 'alpha', to, text: 'Continue' })
      return board.rawPostBySeq(seq)?.route?.targets.find((t) => t.member === 'child')
    }
    const denied = { member: 'child', authority: 'notify', suppressed: 'no_current_collaboration' }
    expect(await target(['@child'])).toEqual({ member: 'child', authority: 'collaborator' })
    expect(await target(['@child', '@beta'])).toEqual(denied)
    board.setFinished(true)
    board.setFinished(false)
    await board.postSystem('[reopened] New round')
    board.transitionMember('child', { type: 'stop', waitSince: board.head })
    expect(await target(['@child'])).toEqual(denied)
    board.close()
  })

  it('persists routes in sequence without duplicating derived mentions or via_channel', async () => {
    const { board, dir } = setupBoard()
    const first = await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha one' })
    const second = await board.append({ agent: 'alpha', to: [], text: 'two' })
    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)
    expect(board.head).toBe(2)

    const lines = readFileSync(join(dir, 'board.jsonl'), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    const diskRecord = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(diskRecord['seq']).toBe(1)
    expect(diskRecord['agent']).toBe('coordinator')
    expect(diskRecord['text']).toBe('@alpha one')
    expect(diskRecord['route']).toEqual({
      selectors: ['@alpha'],
      targets: [{ member: 'alpha', authority: 'coordinator' }],
    })
    expect((JSON.parse(lines[1]!) as Record<string, unknown>)['route']).toEqual({
      selectors: [],
      targets: [],
    })
    expect(diskRecord['mentions']).toBeUndefined()
    expect(diskRecord['via_channel']).toBeUndefined()

    const page = board.read('alpha', { since: 0, advance: false })
    expect(page.messages[0]?.mentions).toEqual(['alpha'])
    board.close()
  })

  it('advances cursor only across returned messages under a byte cap', async () => {
    const { board } = setupBoard()
    for (let i = 1; i <= 6; i++) {
      await board.append({
        agent: 'coordinator',
        to: [],
        text: `message-${String(i)}-${'x'.repeat(80)}`,
      })
    }
    const trimmedPage = board.read('alpha', { since: 0, limit: 6, maxBytes: 300 })
    expect(trimmedPage.trimmed).toBe(true)
    expect(trimmedPage.messages.length).toBeLessThan(6)
    expect(board.member('alpha')?.last_read_seq).toBe(trimmedPage.tail_from_seq)

    const nextPage = board.read('alpha', {
      since: trimmedPage.tail_from_seq,
      limit: 6,
      maxBytes: 10000,
    })
    expect(nextPage.messages[0]?.seq).toBeGreaterThan(trimmedPage.tail_from_seq)
    board.close()
  })

  it('rejects unknown selectors and oversized messages without consuming seq', async () => {
    expect(SWARM_MAX_POST_BYTES).toBe(65536)
    const { board } = setupBoard()
    await expect(
      board.append({ agent: 'coordinator', to: ['@name'], text: '@name take this' }),
    ).rejects.toThrow(/unknown recipient.*@name/i)
    expect(board.head).toBe(0)

    await expect(
      board.append({ agent: 'alpha', to: [], text: 'x'.repeat(SWARM_MAX_POST_BYTES + 1) }),
    ).rejects.toThrow(/65536/)
    expect(board.head).toBe(0)

    const valid = await board.append({ agent: 'coordinator', to: [], text: '@nobody hello' })
    expect(valid.seq).toBe(1)
    expect(valid.warnings).toEqual([])
    expect(valid.message.addressed_members).toEqual([])

    await board.append({ agent: 'alpha', to: [], text: 'x'.repeat(SWARM_MAX_POST_BYTES) })
    expect(board.head).toBe(2)
    board.close()
  })

  it.each([65536, 65537])('checks a multibyte member post of %i UTF-8 bytes', async (bytes) => {
    const { board } = setupBoard()
    const text = '🌊'.repeat(16384) + (bytes === 65537 ? 'x' : '')
    const result = board.append({ agent: 'alpha', to: [], text })
    if (bytes === 65536) {
      await expect(result).resolves.toMatchObject({ seq: 1, message: { text } })
    } else {
      await expect(result).rejects.toThrow(/65537 bytes.*65536/)
      expect(board.head).toBe(0)
    }
    board.close()
  })

  async function setupSelectorBoard() {
    const { board } = setupBoard()
    await board.createChannel({ name: 'old', topic: 'old', by: 'coordinator' })
    await board.archiveChannel({ name: 'old', by: 'coordinator' })
    await board.createChannel({ name: 'live', topic: 'live', by: 'coordinator' })
    board.transitionMember('beta', { type: 'kill' })
    board.addMember({
      name: 'failed',
      role: 'worker',
      conversation_id: 'cf',
      status: 'waiting',
      phase: 'failed',
    })
    board.addMember({
      name: 'sleepy',
      role: 'worker',
      conversation_id: 'cs',
      status: 'stopped',
      phase: 'stopped',
    })
    board.addMember({ name: 'mix-1', role: 'worker', conversation_id: 'cm1', killed: true })
    board.addMember({ name: 'mix-2', role: 'worker', conversation_id: 'cm2', status: 'waiting' })
    board.addMember({ name: 'deadgrp-1', role: 'worker', conversation_id: 'cd1', killed: true })
    board.addMember({
      name: 'deadgrp-2',
      role: 'worker',
      conversation_id: 'cd2',
      status: 'waiting',
      phase: 'failed',
    })
    board.addMember({
      name: 'failgrp-0',
      role: 'worker',
      conversation_id: 'cf0',
      status: 'waiting',
    })
    board.addMember({
      name: 'failgrp-1',
      role: 'worker',
      conversation_id: 'cf1',
      status: 'waiting',
      phase: 'failed',
    })
    board.addMember({
      name: 'zerogrp-0',
      role: 'worker',
      conversation_id: 'cz0',
      status: 'waiting',
    })
    board.addMember({
      name: 'zerogrp-01',
      role: 'worker',
      conversation_id: 'cz1',
      status: 'waiting',
    })

    return board
  }

  it('treats quoted addresses and plain names as prose in board-only posts', async () => {
    const board = await setupSelectorBoard()
    for (const text of [
      '@#main hi',
      '@#MAIN.x hi',
      '`@#main` literal',
      '```\n@#main\n```',
      '@<mention> hi',
      '@name(x) hi',
      '@mention hi',
      '`@name` ``@<mention>`` @sleepy @#live @#main_x @#main-2',
      '`@#ghost` and ```\n@#old\n``` and ``@ghost``',
      '@alpha @all @beta group:mix',
    ]) {
      const posted = await board.append({ agent: 'coordinator', to: [], text })
      expect(posted.warnings).toEqual([])
      expect(posted.message).toMatchObject({ text, mentions: [], addressed_members: [] })
      expect(board.deliveryDetail(posted.seq).recipients).toEqual([])
      expect(board.concerns(board.member('alpha'), posted.message)).toBe(false)
    }

    board.close()
  })

  it('rejects invalid selectors atomically and distinguishes suppressed targets', async () => {
    const board = await setupSelectorBoard()
    const headBefore = board.head
    for (const [selector, reason] of [
      ['@#main', /use "@all"/i],
      ['@#ghost', /unknown or archived channel/i],
      ['@#old', /unknown or archived channel/i],
      ['@ghost', /unknown recipient/i],
      ['@mix', /unknown recipient/i],
      ['group:zerogrp', /unknown group/i],
      ['alpha', /invalid/i],
      ['@<mention>', /invalid/i],
    ] as const) {
      await expect(
        board.append({ agent: 'coordinator', to: ['@alpha', selector], text: 'check' }),
      ).rejects.toThrow(reason)
      expect(board.head).toBe(headBefore)
    }

    const categorized = await board.append({
      agent: 'coordinator',
      to: ['@sleepy', '@beta', '@beta', '@failed', 'group:mix', 'group:deadgrp', 'group:failgrp'],
      text: '@ghost @beta @failed @#ghost @#old @ghost @mix @deadgrp @failgrp @zerogrp',
    })
    expect(categorized.warnings).toEqual([
      '@beta suppressed: killed.',
      '@deadgrp-1 suppressed: killed.',
      '@mix-1 suppressed: killed.',
    ])
    expect(categorized.message.addressed_members?.toSorted()).toEqual([
      'beta',
      'deadgrp-1',
      'deadgrp-2',
      'failed',
      'failgrp-1',
      'mix-1',
      'mix-2',
      'sleepy',
    ])
    expect(
      board
        .deliveryDetail(categorized.seq)
        .recipients.filter((r) => r.status === 'suppressed')
        .map((r) => r.recipient),
    ).toEqual(['beta', 'deadgrp-1', 'mix-1'])
    expect(board.concerns(board.member('sleepy'), categorized.message)).toBe(true)

    const sys = await board.postSystem('@alpha @ghost @name @#main system notice')
    expect(sys.warnings).toEqual([])
    expect(sys.message.addressed_members).toEqual([])
    board.close()
  })

  it('preserves placeholders and quoted text during preflight with or without additional roster names', () => {
    const { board } = setupBoard()
    for (const text of [
      '@name do slice',
      'Ask @<mention> to check',
      'Ask @member and `@name` and `@<mention>` in @#main',
    ]) {
      expect(board.validatePost({ agent: 'coordinator', text })).toEqual({
        body: text,
        channel: 'main',
      })
    }
    expect(() => board.validatePost({ agent: 'coordinator', text: '   ' })).toThrow(/empty/)
    expect(() =>
      board.validatePost({ agent: 'coordinator', text: '@alpha', channel: 'unknown' }),
    ).toThrow(/does not exist/)
    board.close()
  })

  it('reconstructs channels from control records without channels.json and preserves history', async () => {
    const { board, dir } = setupBoard()
    expect(existsSync(join(dir, 'channels.json'))).toBe(false)
    await board.createChannel({ name: 'parser', topic: 'parser work', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'beta', channel: 'parser', by: 'coordinator' })
    await board.unsubscribe({ name: 'beta', channel: 'parser', by: 'coordinator' })
    expect(board.member('beta')?.channels).toEqual([])

    await board.append({ agent: 'alpha', to: [], text: 'in parser' })
    expect(board.messages[board.messages.length - 1]).toMatchObject({ channel: 'parser' })

    await board.append({ agent: 'coordinator', to: ['@#parser'], text: '@#parser check status' })
    const readAlpha = board.read('alpha', { since: 0, advance: false })
    const channelPost = readAlpha.messages.find((msg) => msg.text.includes('@#parser'))
    expect(channelPost?.channel_mentions).toEqual(['parser'])
    expect(channelPost?.via_channel).toEqual(['alpha'])

    await board.archiveChannel({ name: 'parser', by: 'coordinator' })
    expect(board.homeChannelOf('alpha')).toBe('main')
    await board.append({ agent: 'alpha', to: [], text: 'back in main' })
    expect(existsSync(join(dir, 'channels.json'))).toBe(false)

    const visible = board.visibleTo('alpha')
    expect(visible.map((m) => m.text)).toEqual([
      'in parser',
      '@#parser check status',
      'back in main',
    ])

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir, readOnly: true })
    expect(reloaded.listChannels().find((c) => c.name === 'parser')?.archived).toBe(true)
    expect(reloaded.member('alpha')?.channels).toEqual(['parser'])
    expect(reloaded.member('beta')?.channels).toEqual([])
    reloaded.close()
    board.close()
  })

  it('tolerates a torn final JSONL line on reload', async () => {
    const { board, dir } = setupBoard()
    await board.append({ agent: 'coordinator', to: [], text: 'durable line' })
    board.close()

    const boardFile = join(dir, 'board.jsonl')
    writeFileSync(boardFile, `${readFileSync(boardFile, 'utf8')}{"seq":2,"broken":`, 'utf8')

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
    expect(reloaded.head).toBe(1)
    expect(reloaded.posts()).toHaveLength(1)
    reloaded.close()
  })

  it('persists strictly 15 native fields in members.json and omits killed/auxiliary roles from status/graph', async () => {
    const { board, dir } = setupBoard()
    board.addMember({ name: 'narrator', role: 'narrator', conversation_id: 'cn' })
    board.addMember({ name: 'monitor', role: 'monitor', conversation_id: 'cm' })
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    await board.append({ agent: 'coordinator', to: ['@#parser'], text: '@#parser sync' })
    await board.append({ agent: 'alpha', to: ['@narrator'], text: '@narrator hidden' })

    let changeEvents = 0
    const unsubChange = board.onChange(() => {
      changeEvents += 1
    })
    board.transitionMember('alpha', { type: 'set_paused', paused: true })
    expect(board.member('alpha')?.phase).toBe('paused')
    expect(changeEvents).toBe(1)
    unsubChange()

    board.setFinished(true)
    board.updateMemberMetadata('beta', { fork_of: 'coordinator' })
    board.transitionMember('beta', { type: 'kill' })
    expect(board.member('beta')?.phase).toBe('killed')

    const runtimeDisk = JSON.parse(readFileSync(join(dir, 'runtime.json'), 'utf8')) as {
      swarm_id: string
      created_at: string
      finished: boolean
      members: Record<string, Record<string, unknown>>
    }
    expect(runtimeDisk.swarm_id).toBe('test-swarm')
    expect(runtimeDisk.finished).toBe(true)
    expect(runtimeDisk.members['alpha']?.['paused']).toBe(true)
    expect(runtimeDisk.members['beta']?.['fork_of']).toBe('coordinator')

    const disk = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
      title: string
      members: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(disk).sort()).toEqual(['members', 'title'])
    const alphaDisk = disk.members['alpha']
    expect(alphaDisk).toBeDefined()
    expect(Object.keys(alphaDisk ?? {}).sort()).toEqual([
      'added_by',
      'applied_model',
      'channels',
      'conversation_id',
      'desired_model',
      'desired_state',
      'killed',
      'last_nudged_seq',
      'last_park_blocked_seq',
      'last_read_seq',
      'model',
      'phase',
      'role',
      'wait_since',
      'wake_mode',
    ])

    const status = board.status()
    expect(status.killedCount).toBe(1)
    expect(status.finished).toBe(true)
    expect(status.members.some((m) => m.name === 'beta')).toBe(false)
    const alphaStatus = status.members.find((m) => m.name === 'alpha')
    expect(alphaStatus?.state).toBe('stopped')
    expect(alphaStatus?.last_post).toMatch(/^#4 /)
    expect(board.lastPostOf('alpha')?.seq).toBe(4)

    const projection = board.projectionSummary()
    expect(projection.counts.live).toBe(4)
    expect(projection.counts.killed).toBe(1)
    const killedBeta = projection.members.find((m) => m.name === 'beta')
    expect(killedBeta?.killed).toBe(true)
    expect(killedBeta?.state).toBe('killed')
    expect(killedBeta?.last_post).toBe('—')

    const graph = board.graph()
    expect(graph.nodes.some((n) => n.id === 'narrator' || n.id === 'monitor')).toBe(false)
    expect(
      graph.edges.some((e) => e.from === 'coordinator' && e.to === 'alpha' && e.weight === 1),
    ).toBe(true)
    expect(graph.edges.some((e) => e.to === 'narrator' || e.to === 'monitor')).toBe(false)
    board.close()
  })

  it('tracks live worker count, retains killed members permanently across reload, and exposes a narrowed seam', async () => {
    const { board, dir } = setupBoard()
    expect(board.liveWorkerCount()).toBe(2)
    expect(board.workers().map((m) => m.name)).toEqual(['alpha', 'beta'])
    board.transitionMember('beta', { type: 'kill' })
    expect(board.liveWorkerCount()).toBe(1)
    expect(board.workers().map((m) => m.name)).toEqual(['alpha'])
    expect(board.workers({ includeKilled: true }).map((m) => m.name)).toEqual(['alpha', 'beta'])
    expect(board.member('beta')?.killed).toBe(true)
    board.close()

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
    expect(reloaded.liveWorkerCount()).toBe(1)
    expect(reloaded.member('beta')?.killed).toBe(true)
    reloaded.close()

    type RemovedBoardKey = Extract<
      keyof Board,
      | 'validateName'
      | 'validateChannelName'
      | 'validateAdd'
      | 'stateOf'
      | 'parkedOn'
      | 'hasChannel'
      | 'isPaused'
      | 'persistMembers'
      | 'persistRuntime'
      | 'setPaused'
    >
    expectTypeOf<RemovedBoardKey>().toBeNever()
  })

  it('atomically reads and writes overview view.json', async () => {
    const { board } = setupBoard()
    expect(board.readOverviewView()).toBeNull()
    board.writeOverviewViewAtomic({
      version: 1,
      as_of_seq: 1,
      updated_at: '2026-12-10T04:00:00.000Z',
      headline: 'Active',
      phase: { label: 'Build', index: 1, total: 2 },
      goal: { title: 'Goal title', line: 'Goal line' },
      running_summary: 'Summary',
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: { coordinator: 'Running' },
    })
    expect(board.readOverviewView()?.headline).toBe('Active')
    board.close()
  })

  it('serializes concurrent posts and channel control records with monotonic seq', async () => {
    const { board, dir } = setupBoard()
    await Promise.all([
      board.append({ agent: 'coordinator', to: [], text: 'first post' }),
      board.createChannel({ name: 'backend', topic: 'backend', by: 'coordinator' }),
      board.append({ agent: 'alpha', to: [], text: 'second post' }),
    ])
    await board.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })

    expect(board.head).toBe(4)
    expect(board.messages.map((record) => record.seq)).toEqual([1, 2, 3, 4])

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir, readOnly: true })
    expect(reloaded.head).toBe(4)
    expect(reloaded.messages.map((record) => record.seq)).toEqual([1, 2, 3, 4])
    reloaded.close()
    board.close()
  })

  it('freezes numbered group:dev targets and keeps @dev exact in receipts, concerns and graph', async () => {
    const { board, dir } = setupBoard()
    for (const name of ['dev-0', 'dev-01', 'dev-1', 'dev-2']) {
      board.addMember({ name, role: 'worker', conversation_id: 'c-' + name, status: 'waiting' })
    }
    await expect(
      board.append({ agent: 'coordinator', to: ['@dev'], text: 'coordinate' }),
    ).rejects.toThrow(/unknown recipient/i)
    board.addMember({ name: 'dev', role: 'worker', conversation_id: 'c-dev', status: 'waiting' })
    const group = await board.append({
      agent: 'coordinator',
      to: ['group:dev'],
      text: '@dev coordinate',
    })
    const peer = await board.append({ agent: 'dev-1', to: ['group:dev'], text: '@all sync' })
    const exact = await board.append({
      agent: 'coordinator',
      to: ['@dev'],
      text: '@dev-2 @all group:dev',
    })
    board.addMember({
      name: 'dev-3',
      role: 'worker',
      conversation_id: 'c-dev-3',
      status: 'waiting',
    })
    board.close()

    const reloaded = new Board({ dir, swarmId: 'test-swarm', readOnly: true })
    for (const [seq, names] of [
      [group.seq, ['dev-1', 'dev-2']],
      [peer.seq, ['dev-2']],
      [exact.seq, ['dev']],
    ] as const) {
      const post = reloaded.rawPostBySeq(seq)!
      expect(reloaded.decorateMessage(post).addressed_members).toEqual(names)
      expect(reloaded.deliveryDetail(seq).recipients.map((r) => r.recipient)).toEqual(names)
      expect(reloaded.concerns(reloaded.member('dev-3'), post)).toBe(false)
    }
    expect(reloaded.concerns(reloaded.member('dev-2'), exact.message)).toBe(false)
    expect(reloaded.graph().edges).toEqual([
      { from: 'coordinator', to: 'dev-1', weight: 1 },
      { from: 'coordinator', to: 'dev-2', weight: 1 },
      { from: 'dev-1', to: 'dev-2', weight: 1 },
      { from: 'coordinator', to: 'dev', weight: 1 },
    ])
    reloaded.close()
  })

  it('rejects non-canonical roles on roster writes and normalizes legacy verifier entries on read', () => {
    const { board, dir } = setupBoard()
    expect(() =>
      board.addMember({
        name: 'legacy-write',
        role: 'verifier' as unknown as SwarmMemberRole,
      }),
    ).toThrow(/invalid swarm member role/i)
    expect(board.member('legacy-write')).toBeNull()
    const writtenBefore = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
      members: Record<string, { role: string }>
    }
    expect(writtenBefore.members['legacy-write']).toBeUndefined()
    board.close()

    const legacyDir = makeTempDir()
    writeFileSync(
      join(legacyDir, 'members.json'),
      `${JSON.stringify(
        {
          title: 'Legacy Board',
          members: {
            coordinator: {
              conversation_id: 'c0',
              model: 'mock-fast',
              role: 'coordinator',
              wake_mode: 'mentions',
              wait_since: 0,
              last_read_seq: 0,
              last_nudged_seq: 0,
              last_park_blocked_seq: 0,
              killed: false,
              added_by: null,
              channels: [],
              desired_state: '',
              desired_model: 'mock-fast',
              applied_model: 'mock-fast',
              phase: 'waiting',
            },
            verifier: {
              conversation_id: 'c1',
              model: 'mock-fast',
              role: 'verifier',
              wake_mode: 'mentions',
              wait_since: 1,
              last_read_seq: 1,
              last_nudged_seq: 0,
              last_park_blocked_seq: 0,
              killed: false,
              added_by: 'coordinator',
              channels: [],
              desired_state: '',
              desired_model: 'mock-fast',
              applied_model: 'mock-fast',
              phase: 'waiting',
            },
            reviewer: {
              conversation_id: 'c2',
              model: 'mock-fast',
              role: 'verifier',
              wake_mode: 'mentions',
              wait_since: 1,
              last_read_seq: 1,
              last_nudged_seq: 0,
              last_park_blocked_seq: 0,
              killed: false,
              added_by: 'coordinator',
              channels: [],
              desired_state: '',
              desired_model: 'mock-fast',
              applied_model: 'mock-fast',
              phase: 'waiting',
            },
          },
        },
        null,
        2,
      )}\n`,
      'utf8',
    )

    const reloaded = new Board({
      dir: legacyDir,
      swarmId: 'legacy-swarm',
      workspaceRoot: legacyDir,
    })
    expect(reloaded.member('verifier')?.role).toBe('worker')
    expect(reloaded.member('reviewer')?.role).toBe('worker')
    expect(reloaded.status().members.map((m) => [m.name, m.role])).toEqual([
      ['coordinator', 'coordinator'],
      ['verifier', 'worker'],
      ['reviewer', 'worker'],
    ])
    expect(SwarmProjectionSnapshotSchema.parse(reloaded.projectionSummary()).members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'verifier', role: 'worker' }),
        expect.objectContaining({ name: 'reviewer', role: 'worker' }),
      ]),
    )
    expect(SwarmGraphSnapshotSchema.parse(reloaded.graph()).nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'verifier', role: 'worker' }),
        expect.objectContaining({ id: 'reviewer', role: 'worker' }),
      ]),
    )

    reloaded.markRead('verifier', 2)
    const persisted = JSON.parse(readFileSync(join(legacyDir, 'members.json'), 'utf8')) as {
      members: Record<string, { role: string }>
    }
    expect(persisted.members['verifier']?.role).toBe('worker')
    expect(persisted.members['reviewer']?.role).toBe('worker')
    reloaded.close()
  })

  it('persists multi-workspace descriptors in runtime.json while keeping members.json strictly at 15 native keys', () => {
    const { board, dir } = setupBoard()
    const multiWorkspaces = [
      {
        kind: 'branch' as const,
        path: join(dir, 'workspaces', 'multi'),
        owned: true,
        worktree: true,
      },
      {
        kind: 'share' as const,
        path: join(dir, 'workspaces', 'multi-2'),
        owned: true,
        worktree: false,
      },
    ]
    board.addMember({
      name: 'multi',
      role: 'worker',
      workspace: multiWorkspaces[0]!,
      workspaces: multiWorkspaces,
    })
    expect(board.member('multi')?.workspaces).toEqual(multiWorkspaces)
    expect(board.projectionSummary().members.find((m) => m.name === 'multi')?.workspaces).toEqual(
      multiWorkspaces,
    )
    board.close()

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
    expect(reloaded.member('multi')?.workspaces).toEqual(multiWorkspaces)
    const membersDisk = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(membersDisk.members['multi'] ?? {}).sort()).toEqual(
      [...NATIVE_MEMBER_KEYS].sort(),
    )
    expect(membersDisk.members['multi']?.['workspaces']).toBeUndefined()
    reloaded.close()
  })

  it('enforces burst capacity via injectable RateLimiter and rejects excess posts without advancing head', async () => {
    const dir = makeTempDir()
    const time = 1000
    const rateLimiter = new RateLimiter({
      capacity: 2,
      ratePerSecond: 10,
      now: () => time,
    })
    const board = new Board({ dir, swarmId: 'rl-burst', workspaceRoot: dir, rateLimiter })
    board.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'c0' })

    const first = await board.append({ agent: 'coordinator', to: [], text: 'one' })
    const second = await board.append({ agent: 'coordinator', to: [], text: 'two' })
    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)

    await expect(board.append({ agent: 'coordinator', to: [], text: 'three' })).rejects.toThrow(
      'posting too fast; slow down and retry (limit 600 posts a minute)',
    )
    expect(board.head).toBe(2)
    expect(readFileSync(join(dir, 'board.jsonl'), 'utf8').trim().split('\n')).toHaveLength(2)
    board.close()
  })

  it('refills tokens at ratePerSecond, accumulates fractional intervals, caps at capacity, and clamps backward clock jumps', async () => {
    const dir = makeTempDir()
    let time = 1000
    const rateLimiter = new RateLimiter({
      capacity: 2,
      ratePerSecond: 10,
      now: () => time,
    })
    const board = new Board({ dir, swarmId: 'rl-refill', workspaceRoot: dir, rateLimiter })
    board.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'c0' })

    await board.append({ agent: 'coordinator', to: [], text: 'p1' })
    await board.append({ agent: 'coordinator', to: [], text: 'p2' })

    time += 0.05
    await expect(board.append({ agent: 'coordinator', to: [], text: 'too-soon' })).rejects.toThrow(
      'posting too fast; slow down and retry (limit 600 posts a minute)',
    )

    time += 0.05
    const recovered = await board.append({ agent: 'coordinator', to: [], text: 'p3' })
    expect(recovered.seq).toBe(3)
    await expect(
      board.append({ agent: 'coordinator', to: [], text: 'drained-again' }),
    ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')

    time += 100
    expect((await board.append({ agent: 'coordinator', to: [], text: 'p4' })).seq).toBe(4)
    expect((await board.append({ agent: 'coordinator', to: [], text: 'p5' })).seq).toBe(5)
    await expect(board.append({ agent: 'coordinator', to: [], text: 'capped' })).rejects.toThrow(
      'posting too fast; slow down and retry (limit 600 posts a minute)',
    )

    time -= 50
    await expect(
      board.append({ agent: 'coordinator', to: [], text: 'backward-clock' }),
    ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')
    time += 0.1
    expect((await board.append({ agent: 'coordinator', to: [], text: 'p6' })).seq).toBe(6)
    board.close()
  })

  it('rejects mixed recipients without spending the only token or reserving a sequence', async () => {
    const { board } = setupBoard({ rateLimiter: new RateLimiter({ capacity: 1, now: () => 0 }) })
    const post = { agent: 'coordinator', text: 'check' }
    await expect(board.append({ ...post, to: ['@alpha', '@ghost'] })).rejects.toThrow(
      /unknown recipient.*@ghost/i,
    )
    expect(board.head).toBe(0)
    await expect(board.append({ ...post, to: ['@alpha'] })).resolves.toMatchObject({ seq: 1 })
    await expect(board.append({ ...post, to: [] })).rejects.toThrow(/posting too fast/)
    board.close()
  })

  it('charges only one token for a keyed retry at a fixed time', async () => {
    const { board } = setupBoard({ rateLimiter: new RateLimiter({ capacity: 2, now: () => 0 }) })
    const post = (request_id: string) =>
      board.append({ agent: 'alpha', to: ['@beta'], text: 'check', request_id })
    await expect(post('first')).resolves.toMatchObject({ seq: 1 })
    await expect(post('first')).resolves.toMatchObject({ seq: 1, duplicate: true })
    await expect(post('second')).resolves.toMatchObject({ seq: 2 })
    await expect(post('third')).rejects.toThrow(/posting too fast/)
    expect(board.head).toBe(2)
    board.close()
  })

  it('charges only one token and emits one wake for eight concurrent keyed posts', async () => {
    const { board } = setupBoard({ rateLimiter: new RateLimiter({ capacity: 2, now: () => 0 }) })
    const input = { agent: 'alpha', to: ['@beta'], text: 'check', request_id: 'same' }
    const wakes: number[] = []
    board.onWake(({ seq }) => wakes.push(seq))
    const results = await Promise.all(Array.from({ length: 8 }, () => board.append(input)))
    expect(results.filter((r) => r.duplicate)).toHaveLength(7)
    expect(new Set(results.map((r) => r.seq))).toEqual(new Set([1]))
    expect(board.posts()).toHaveLength(1)
    expect(wakes).toEqual([1])
    await expect(board.append({ ...input, request_id: 'another' })).resolves.toMatchObject({
      seq: 2,
    })
    board.close()
  })

  it('exempts Control Records from rate limiting and does not spend tokens on invalid appends', async () => {
    const dir = makeTempDir()
    let time = 1000
    const rateLimiter = new RateLimiter({
      capacity: 1,
      ratePerSecond: 10,
      now: () => time,
    })
    const board = new Board({ dir, swarmId: 'rl-control', workspaceRoot: dir, rateLimiter })
    board.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'c0' })
    board.addMember({ name: 'alpha', role: 'worker', conversation_id: 'c1' })

    await expect(board.append({ agent: 'coordinator', to: [], text: '   ' })).rejects.toThrow(
      /empty/,
    )
    await expect(
      board.append({ agent: 'coordinator', to: ['@name'], text: '@name invalid' }),
    ).rejects.toThrow(/unknown recipient.*@name/i)
    await expect(
      board.append({ agent: 'coordinator', to: ['@#main'], text: '@#main invalid' }),
    ).rejects.toThrow(/use "@all".*@#main/i)

    let postEvents = 0
    board.onPost(() => {
      postEvents += 1
    })

    const posted = await board.append({ agent: 'coordinator', to: [], text: 'uses single token' })
    expect(posted.seq).toBe(1)
    expect(postEvents).toBe(1)

    await expect(board.append({ agent: 'alpha', to: [], text: 'blocked post' })).rejects.toThrow(
      'posting too fast; slow down and retry (limit 600 posts a minute)',
    )
    expect(postEvents).toBe(1)

    const ch = await board.createChannel({ name: 'ops', topic: 'ops channel', by: 'coordinator' })
    expect(ch.name).toBe('ops')
    await board.subscribe({ name: 'alpha', channel: 'ops', by: 'coordinator' })
    await board.unsubscribe({ name: 'alpha', channel: 'ops', by: 'coordinator' })
    const archived = await board.archiveChannel({ name: 'ops', by: 'coordinator' })
    expect(archived.archived).toBe(true)
    expect(board.head).toBe(5)

    await expect(
      board.append({ agent: 'coordinator', to: [], text: 'still rate limited' }),
    ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')

    time += 0.1
    const afterRefill = await board.append({ agent: 'alpha', to: [], text: 'recovered' })
    expect(afterRefill.seq).toBe(6)
    expect(postEvents).toBe(2)
    board.close()
  })

  it('enforces a default process-level 600-capacity 10/s rate limiter shared across Board instances', async () => {
    const dirA = makeTempDir()
    const dirB = makeTempDir()
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
    vi.resetModules()
    try {
      const { Board: IsolatedBoard } = await import('@host/board')
      const boardA = new IsolatedBoard({ dir: dirA, swarmId: 'rl-default-a', workspaceRoot: dirA })
      const boardB = new IsolatedBoard({ dir: dirB, swarmId: 'rl-default-b', workspaceRoot: dirB })
      try {
        boardA.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'ca' })
        boardB.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'cb' })

        for (let i = 1; i <= 300; i += 1) {
          await boardA.append({ agent: 'coordinator', to: [], text: `a-${String(i)}` })
          await boardB.append({ agent: 'coordinator', to: [], text: `b-${String(i)}` })
        }
        expect(boardA.head).toBe(300)
        expect(boardB.head).toBe(300)

        await expect(
          boardB.append({ agent: 'coordinator', to: [], text: 'b-301' }),
        ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')
        await expect(
          boardA.append({ agent: 'coordinator', to: [], text: 'a-301' }),
        ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')

        const ch = await boardA.createChannel({
          name: 'urgent',
          topic: 'control exempt',
          by: 'coordinator',
        })
        expect(ch.name).toBe('urgent')

        vi.advanceTimersByTime(100)
        const refilled = await boardB.append({ agent: 'coordinator', to: [], text: 'b-recovered' })
        expect(refilled.seq).toBe(301)

        await expect(
          boardA.append({ agent: 'coordinator', to: [], text: 'a-still-limited' }),
        ).rejects.toThrow('posting too fast; slow down and retry (limit 600 posts a minute)')
      } finally {
        boardA.close()
        boardB.close()
      }
    } finally {
      vi.useRealTimers()
      vi.resetModules()
    }
  })

  it('recovers unfinished boards on new host mount while preserving in-process re-reads, killed members, and finished boards', async () => {
    const dir = makeTempDir()
    const active = new Board({ dir, swarmId: 'recovery-swarm', workspaceRoot: dir })
    active.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c-coord',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 2,
      last_read_seq: 2,
      boardToolsUnlocked: false,
    })
    active.addMember({
      name: 'alpha',
      role: 'worker',
      conversation_id: 'c-alpha',
      dsh_session_id: 'sess-alpha',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 3,
      last_read_seq: 2,
      paused: false,
      channels: ['api'],
    })
    active.addMember({
      name: 'monitor',
      role: 'monitor',
      conversation_id: 'c-mon',
      status: 'waiting',
      phase: 'paused',
      wake_mode: 'anything',
      wait_since: 4,
      paused: true,
    })
    active.addMember({
      name: 'narrator',
      role: 'narrator',
      conversation_id: 'c-nar',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'anything',
      wait_since: 4,
      paused: false,
    })
    active.addMember({
      name: 'dead',
      role: 'worker',
      conversation_id: 'c-dead',
      status: 'waiting',
      phase: 'waiting',
    })
    active.transitionMember('dead', { type: 'kill' })

    expect(() => new Board({ dir, swarmId: 'recovery-swarm', workspaceRoot: dir })).toThrow(
      /locked/i,
    )

    const readOnlyProbe = new Board({
      dir,
      swarmId: 'recovery-swarm',
      workspaceRoot: dir,
      readOnly: true,
    })
    expect(readOnlyProbe.member('alpha')?.status).toBe('working')
    readOnlyProbe.close()

    active.close()

    const remounted = new Board({ dir, swarmId: 'recovery-swarm', workspaceRoot: dir })
    expect(remounted.member('alpha')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      paused: false,
      last_read_seq: 2,
      channels: ['api'],
      dsh_session_id: 'sess-alpha',
    })
    expect(remounted.member('monitor')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      paused: false,
    })
    expect(remounted.member('narrator')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      paused: false,
    })
    expect(remounted.member('dead')).toMatchObject({
      killed: true,
      status: 'stopped',
      phase: 'killed',
      wake_mode: 'working',
      wait_since: 0,
    })
    expect(remounted.member('coordinator')).toMatchObject({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 2,
      last_read_seq: 2,
      boardToolsUnlocked: true,
    })
    const disk = JSON.parse(readFileSync(join(dir, 'members.json'), 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    expect(Object.keys(disk.members['alpha'] ?? {})).toHaveLength(15)
    remounted.close()

    const finishedDir = makeTempDir()
    const finishedBoard = new Board({
      dir: finishedDir,
      swarmId: 'finished-swarm',
      workspaceRoot: finishedDir,
    })
    finishedBoard.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
      phase: 'done',
      finished: true,
      boardToolsUnlocked: false,
    })
    finishedBoard.addMember({
      name: 'alpha',
      role: 'worker',
      conversation_id: 'c1',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'anything',
      wait_since: 5,
    })
    finishedBoard.setFinished(true)
    finishedBoard.close()

    const remountedFinished = new Board({
      dir: finishedDir,
      swarmId: 'finished-swarm',
      workspaceRoot: finishedDir,
    })
    expect(remountedFinished.finished).toBe(true)
    expect(remountedFinished.member('alpha')).toMatchObject({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'anything',
      wait_since: 5,
    })
    expect(remountedFinished.member('coordinator')?.boardToolsUnlocked).toBe(false)
    remountedFinished.close()

    const coordOnlyDir = makeTempDir()
    const coordOnly = new Board({
      dir: coordOnlyDir,
      swarmId: 'coord-only',
      workspaceRoot: coordOnlyDir,
    })
    coordOnly.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
      phase: 'waiting',
      boardToolsUnlocked: false,
    })
    coordOnly.close()

    const remountedCoordOnly = new Board({
      dir: coordOnlyDir,
      swarmId: 'coord-only',
      workspaceRoot: coordOnlyDir,
    })
    expect(remountedCoordOnly.member('coordinator')).toMatchObject({
      status: 'waiting',
      boardToolsUnlocked: false,
    })
    remountedCoordOnly.close()
  })

  it('validates channel topic up to 1024 UTF-8 bytes without truncation and rejects @ or line breaks', async () => {
    const { board, dir } = setupBoard()
    const exactAscii = 'a'.repeat(1024)
    const createdAscii = await board.createChannel({
      name: 'ascii-max',
      topic: exactAscii,
      by: 'coordinator',
    })
    expect(createdAscii.topic).toBe(exactAscii)

    const exactUtf8 = 'é'.repeat(512)
    const createdUtf8 = await board.createChannel({
      name: 'utf8-max',
      topic: exactUtf8,
      by: 'coordinator',
    })
    expect(createdUtf8.topic).toBe(exactUtf8)

    await expect(
      board.createChannel({ name: 'too-long-ascii', topic: 'a'.repeat(1025), by: 'coordinator' }),
    ).rejects.toThrow('topic is longer than 1024 bytes')

    await expect(
      board.createChannel({
        name: 'too-long-utf8',
        topic: `${'é'.repeat(512)}a`,
        by: 'coordinator',
      }),
    ).rejects.toThrow('topic is longer than 1024 bytes')

    for (const badTopic of ['ping @alpha', 'line1\nline2', 'line1\rline2']) {
      await expect(
        board.createChannel({ name: 'bad-topic', topic: badTopic, by: 'coordinator' }),
      ).rejects.toThrow("a topic may not contain '@' or line breaks")
    }

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir, readOnly: true })
    expect(reloaded.getChannel('ascii-max')?.topic).toBe(exactAscii)
    expect(reloaded.getChannel('utf8-max')?.topic).toBe(exactUtf8)
    reloaded.close()
    board.close()
  })

  it('enforces subscription invariants, main protection, wildcard * subscriptions, and home channel fallback', async () => {
    const { board, dir } = setupBoard()
    await board.createChannel({ name: 'api', topic: 'API', by: 'coordinator' })
    await board.createChannel({ name: 'old', topic: 'Old', by: 'coordinator' })
    await board.archiveChannel({ name: 'old', by: 'coordinator' })
    board.transitionMember('beta', { type: 'kill' })

    await expect(
      board.subscribe({ name: 'ghost', channel: 'api', by: 'coordinator' }),
    ).rejects.toThrow('invalid argument: not a member of this swarm: "ghost"')
    await expect(
      board.unsubscribe({ name: 'ghost', channel: 'api', by: 'coordinator' }),
    ).rejects.toThrow('invalid argument: not a member of this swarm: "ghost"')

    await expect(
      board.subscribe({ name: 'beta', channel: 'api', by: 'coordinator' }),
    ).rejects.toThrow('invalid argument: member was killed')
    await expect(
      board.unsubscribe({ name: 'beta', channel: 'api', by: 'coordinator' }),
    ).rejects.toThrow('invalid argument: member was killed')

    await expect(
      board.subscribe({ name: 'alpha', channel: 'missing', by: 'coordinator' }),
    ).rejects.toThrow('no such channel: #missing')
    await expect(
      board.unsubscribe({ name: 'alpha', channel: 'missing', by: 'coordinator' }),
    ).rejects.toThrow('no such channel: #missing')
    await expect(
      board.subscribe({ name: 'alpha', channel: 'old', by: 'coordinator' }),
    ).rejects.toThrow('channel #old is archived')
    await expect(
      board.unsubscribe({ name: 'alpha', channel: 'old', by: 'coordinator' }),
    ).rejects.toThrow('channel #old is archived')

    const headBeforeMainSub = board.head
    const noopMain = await board.subscribe({ name: 'alpha', channel: 'main', by: 'coordinator' })
    expect(noopMain.channels).toEqual([])
    expect(board.head).toBe(headBeforeMainSub)
    await expect(
      board.unsubscribe({ name: 'alpha', channel: 'main', by: 'coordinator' }),
    ).rejects.toThrow(
      'invalid argument: every member is always in #main: it cannot be unsubscribed from',
    )

    const wildAlpha = await board.subscribe({ name: 'alpha', channel: '*', by: 'coordinator' })
    expect(wildAlpha.channels).toEqual(['*'])
    expect(board.homeChannelOf('alpha')).toBe('main')

    await expect(
      board.subscribe({ name: 'alpha', channel: 'api', by: 'coordinator' }),
    ).rejects.toThrow(
      'invalid argument: "alpha" is subscribed to every channel (*); unsubscribe it from * first',
    )
    await expect(
      board.unsubscribe({ name: 'alpha', channel: 'api', by: 'coordinator' }),
    ).rejects.toThrow(
      'invalid argument: "alpha" is subscribed to every channel (*); unsubscribe it from * first',
    )

    await board.append({
      agent: 'coordinator',
      to: [],
      text: 'visible via wildcard',
      channel: 'api',
    })
    await board.append({
      agent: 'coordinator',
      to: ['@#api'],
      text: '@#api wildcard mention',
      channel: 'api',
    })
    expect(board.visibleTo('alpha').map((m) => m.text)).toEqual([
      'visible via wildcard',
      '@#api wildcard mention',
    ])
    const mentionMsg = board.posts()[1]!
    expect(board.decorateMessage(mentionMsg).via_channel).toContain('alpha')
    expect(board.concerns(board.member('alpha'), mentionMsg, { mentionsOnly: true })).toBe(true)

    const reloadedWild = new Board({
      dir,
      swarmId: 'test-swarm',
      workspaceRoot: dir,
      readOnly: true,
    })
    expect(reloadedWild.member('alpha')?.channels).toEqual(['*'])
    expect(reloadedWild.homeChannelOf('alpha')).toBe('main')
    reloadedWild.close()

    await board.unsubscribe({ name: 'alpha', channel: '*', by: 'coordinator' })
    expect(board.member('alpha')?.channels).toEqual([])
    expect(board.concerns(board.member('alpha'), mentionMsg, { mentionsOnly: true })).toBe(true)

    await board.subscribe({ name: 'alpha', channel: 'api', by: 'coordinator' })
    expect(board.homeChannelOf('alpha')).toBe('api')
    await board.subscribe({ name: 'alpha', channel: '*', by: 'coordinator' })
    expect(board.member('alpha')?.channels).toEqual(['api', '*'])
    expect(board.homeChannelOf('alpha')).toBe('api')

    board.close()
  })

  it('ignores since, limit, and channel when seqs is supplied and enforces 32 KiB default page cap', async () => {
    const { board } = setupBoard()
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.createChannel({ name: 'secret', topic: 'secret', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    const mainPost = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha main post',
    })
    const secretPost = await board.append({
      agent: 'coordinator',
      to: [],
      text: 'unsubscribed secret',
      channel: 'secret',
    })
    const parserPost = await board.append({
      agent: 'coordinator',
      to: [],
      text: 'parser post',
      channel: 'parser',
    })
    const third = await board.append({
      agent: 'coordinator',
      to: [],
      text: 'third ' + 'x'.repeat(50),
    })
    const fourth = await board.append({
      agent: 'coordinator',
      to: [],
      text: 'fourth ' + 'y'.repeat(50),
    })

    const exact = board.read('alpha', {
      seqs: [mainPost.seq, secretPost.seq, parserPost.seq],
      channel: 'parser',
      since: 100,
      limit: 1,
    })
    expect(exact.messages.map((m) => m.seq)).toEqual([mainPost.seq, parserPost.seq])
    expect(exact.trimmed).toBe(false)
    expect(exact.cut_note).toBeNull()
    expect(exact.missed_note).toBeNull()
    expect(exact.note).toBeNull()
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)

    const seqUniverse = [mainPost.seq, parserPost.seq, third.seq, fourth.seq]
    const trimmedSeqs = board.read('alpha', {
      seqs: seqUniverse,
      channel: 'parser',
      since: 100,
      limit: 1,
      maxBytes: 180,
    })
    expect(trimmedSeqs.trimmed).toBe(true)
    expect(trimmedSeqs.messages.length).toBeLessThan(seqUniverse.length)
    expect(trimmedSeqs.cut_note).toBe(
      `Only ${String(trimmedSeqs.messages.length)} of ${String(seqUniverse.length)} messages asked for fit in the output; ask for the rest by seqs.`,
    )
    expect(trimmedSeqs.cut_note).not.toContain('Pass channel')
    expect(trimmedSeqs.missed_note).toBeNull()
    expect(board.member('alpha')?.last_read_seq).toBe(0)

    const capDir = makeTempDir()
    const capBoard = new Board({ dir: capDir, swarmId: 'cap-32k', workspaceRoot: capDir })
    capBoard.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'c0' })
    capBoard.addMember({ name: 'alpha', role: 'worker', conversation_id: 'c1', status: 'waiting' })
    await capBoard.append({ agent: 'coordinator', to: [], text: 'a'.repeat(20_000) })
    const singleFits = capBoard.read('alpha', { since: 0, advance: false })
    expect(singleFits.trimmed).toBe(false)
    expect(singleFits.messages).toHaveLength(1)

    await capBoard.append({ agent: 'coordinator', to: [], text: 'b'.repeat(20_000) })
    const pairTrims = capBoard.read('alpha', { since: 0, advance: false })
    expect(pairTrims.trimmed).toBe(true)
    expect(pairTrims.messages).toHaveLength(1)
    expect(pairTrims.cut_note).toBe(
      'Only the oldest 1 of 2 messages fit in the output; read on with since=1.',
    )
    capBoard.close()
    board.close()
  })

  it('trims oldest-first for since reads, newest-tail for default reads, appends channel suffix, and clamps limit', async () => {
    const { board } = setupBoard()
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })

    const m1 = await board.append({ agent: 'coordinator', to: [], text: `first ${'x'.repeat(40)}` })
    const m2 = await board.append({
      agent: 'coordinator',
      to: [],
      text: `second ${'y'.repeat(40)}`,
    })
    const m3 = await board.append({ agent: 'coordinator', to: [], text: `third ${'z'.repeat(40)}` })
    const m4 = await board.append({
      agent: 'coordinator',
      to: [],
      text: `fourth ${'w'.repeat(40)}`,
    })

    const oldest = board.read('alpha', { since: 0, limit: 4, maxBytes: 180 })
    expect(oldest.trimmed).toBe(true)
    expect(oldest.messages.map((m) => m.seq)).toEqual([m1.seq])
    expect(oldest.tail_from_seq).toBe(m1.seq)
    expect(oldest.cut_note).toBe(
      `Only the oldest 1 of 4 messages fit in the output; read on with since=${String(m1.seq)}.`,
    )
    expect(oldest.missed_note).toBeNull()
    expect(oldest.note).toBe(oldest.cut_note)

    const newest = board.read('alpha', { limit: 4, maxBytes: 180 })
    expect(newest.trimmed).toBe(true)
    expect(newest.messages.map((m) => m.seq)).toEqual([m4.seq])
    expect(newest.tail_from_seq).toBe(m4.seq)
    expect(newest.cut_note).toBe(
      'Only the newest 1 of 4 messages fit in the output; read older ones with since.',
    )
    expect(newest.note).toBe(newest.cut_note)

    const newestTwo = board.read('alpha', { limit: 4, maxBytes: 360 })
    expect(newestTwo.trimmed).toBe(true)
    expect(newestTwo.messages.map((m) => m.seq)).toEqual([m3.seq, m4.seq])
    expect(newestTwo.tail_from_seq).toBe(m4.seq)
    expect(newestTwo.cut_note).toBe(
      'Only the newest 2 of 4 messages fit in the output; read older ones with since.',
    )

    const p1 = await board.append({
      agent: 'coordinator',
      to: [],
      text: `parser-1 ${'p'.repeat(40)}`,
      channel: 'parser',
    })
    const p2 = await board.append({
      agent: 'coordinator',
      to: [],
      text: `parser-2 ${'q'.repeat(40)}`,
      channel: 'parser',
    })

    const channelOldest = board.read('alpha', {
      since: 0,
      channel: 'parser',
      limit: 2,
      maxBytes: 180,
    })
    expect(channelOldest.trimmed).toBe(true)
    expect(channelOldest.messages.map((m) => m.seq)).toEqual([p1.seq])
    expect(channelOldest.cut_note).toBe(
      `Only the oldest 1 of 2 messages fit in the output; read on with since=${String(p1.seq)}. Pass channel "parser" again.`,
    )

    const channelNewest = board.read('alpha', { channel: 'parser', limit: 2, maxBytes: 180 })
    expect(channelNewest.trimmed).toBe(true)
    expect(channelNewest.messages.map((m) => m.seq)).toEqual([p2.seq])
    expect(channelNewest.cut_note).toBe(
      'Only the newest 1 of 2 messages fit in the output; read older ones with since. Pass channel "parser" again.',
    )

    expect(board.read('alpha', { since: 99 }).tail_from_seq).toBe(99)
    expect(board.read('alpha', { channel: 'empty' }).tail_from_seq).toBe(0)
    expect(board.read('alpha', { since: m1.seq, limit: 0 }).messages.map((m) => m.seq)).toEqual([
      m2.seq,
    ])
    expect(board.read('alpha', { since: m1.seq, limit: 2.9 }).messages.map((m) => m.seq)).toEqual([
      m2.seq,
      m3.seq,
    ])

    const singleOldest = board.read('alpha', { since: p1.seq, limit: 1, maxBytes: 50 })
    expect(singleOldest.trimmed).toBe(true)
    expect(singleOldest.messages.map((m) => m.seq)).toEqual([p2.seq])
    expect(singleOldest.cut_note).toBe(
      `Only the oldest 1 of 1 messages fit in the output; read on with since=${String(p2.seq)}.`,
    )

    const singleNewest = board.read('alpha', { limit: 1, maxBytes: 50 })
    expect(singleNewest.trimmed).toBe(true)
    expect(singleNewest.messages.map((m) => m.seq)).toEqual([p2.seq])
    expect(singleNewest.cut_note).toBe(
      'Only the newest 1 of 1 messages fit in the output; read older ones with since.',
    )

    board.close()
  })

  it('advances MarkSeen cursors only on contiguous unfiltered since reads and computes missed_note after advance', async () => {
    const { board } = setupBoard()
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })

    const ordinary = await board.append({
      agent: 'coordinator',
      to: [],
      text: 'initial ordinary note',
    })
    const mention1 = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: `@alpha handle first ${'a'.repeat(50)}`,
    })
    const selfPost = await board.append({
      agent: 'alpha',
      to: [],
      text: 'alpha self post',
      channel: 'main',
    })
    const parserMention = await board.append({
      agent: 'coordinator',
      to: ['@#parser'],
      text: '@#parser channel mention',
      channel: 'parser',
    })
    const mention2 = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: `@alpha handle second ${'b'.repeat(50)}`,
    })

    const newestPage = board.read('alpha', { limit: 2 })
    expect(newestPage.messages.map((m) => m.seq)).toEqual([parserMention.seq, mention2.seq])
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)
    expect(newestPage.missed_note).toBe(
      `Unread #${String(mention1.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(mention1.seq - 1)} until you reach the head before you swarm_wait.`,
    )
    expect(newestPage.note).toBe(newestPage.missed_note)

    const mainFilterPage = board.read('alpha', { since: 0, channel: 'main' })
    expect(mainFilterPage.messages.length).toBeGreaterThan(0)
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)

    const parserFilterPage = board.read('alpha', { since: 0, channel: 'parser' })
    expect(parserFilterPage.messages.map((m) => m.seq)).toEqual([parserMention.seq])
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)

    const wildcardAllPage = board.read('alpha', { since: 0, channel: '*' })
    expect(wildcardAllPage.messages).toHaveLength(5)
    expect(wildcardAllPage.missed_note).toBeNull()
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)

    const wildcardSkipPage = board.read('alpha', { since: mention1.seq, channel: '*' })
    expect(wildcardSkipPage.messages.map((m) => m.seq)).toEqual([
      selfPost.seq,
      parserMention.seq,
      mention2.seq,
    ])
    expect(wildcardSkipPage.missed_note).toBe(
      `Unread #${String(mention1.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(mention1.seq - 1)} until you reach the head before you swarm_wait.`,
    )
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)

    const seqsPage = board.read('alpha', { seqs: [parserMention.seq, mention2.seq] })
    expect(seqsPage.messages.map((m) => m.seq)).toEqual([parserMention.seq, mention2.seq])
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)
    expect(seqsPage.missed_note).toBe(
      `Unread #${String(mention1.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(mention1.seq - 1)} until you reach the head before you swarm_wait.`,
    )

    const skippedPage = board.read('alpha', { since: mention1.seq })
    expect(skippedPage.messages.map((m) => m.seq)).toEqual([
      selfPost.seq,
      parserMention.seq,
      mention2.seq,
    ])
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)
    expect(skippedPage.missed_note).toBe(
      `Unread #${String(mention1.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(mention1.seq - 1)} until you reach the head before you swarm_wait.`,
    )

    const noAdvance = board.read('alpha', { since: ordinary.seq, limit: 1, advance: false })
    expect(noAdvance.messages.map((m) => m.seq)).toEqual([mention1.seq])
    expect(board.member('alpha')?.last_read_seq).toBe(0)
    expect(board.member('alpha')?.last_nudged_seq).toBe(0)
    expect(noAdvance.missed_note).toBe(
      `Unread #${String(parserMention.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(parserMention.seq - 1)} until you reach the head before you swarm_wait.`,
    )

    const trimmedAdvance = board.read('alpha', { since: ordinary.seq, limit: 4, maxBytes: 220 })
    expect(trimmedAdvance.trimmed).toBe(true)
    expect(trimmedAdvance.messages.map((m) => m.seq)).toEqual([mention1.seq])
    expect(trimmedAdvance.tail_from_seq).toBe(mention1.seq)
    expect(board.member('alpha')?.last_read_seq).toBe(mention1.seq)
    expect(board.member('alpha')?.last_nudged_seq).toBe(mention1.seq)
    expect(trimmedAdvance.cut_note).toBe(
      `Only the oldest 1 of 4 messages fit in the output; read on with since=${String(mention1.seq)}.`,
    )
    expect(trimmedAdvance.missed_note).toBe(
      `Unread #${String(parserMention.seq)} calls on you and is not on this page; more after it may too. Read on from it with since=${String(parserMention.seq - 1)} until you reach the head before you swarm_wait.`,
    )
    expect(trimmedAdvance.note).toBe(`${trimmedAdvance.cut_note}\n${trimmedAdvance.missed_note}`)

    const skipSelfPage = board.read('alpha', { since: selfPost.seq })
    expect(skipSelfPage.messages.map((m) => m.seq)).toEqual([parserMention.seq, mention2.seq])
    expect(board.member('alpha')?.last_read_seq).toBe(mention2.seq)
    expect(board.member('alpha')?.last_nudged_seq).toBe(mention2.seq)
    expect(skipSelfPage.cut_note).toBeNull()
    expect(skipSelfPage.missed_note).toBeNull()
    expect(skipSelfPage.note).toBeNull()

    board.updateMemberMetadata('alpha', { last_nudged_seq: 1 })
    const backwardRead = board.read('alpha', { since: 0, limit: 1 })
    expect(backwardRead.tail_from_seq).toBe(ordinary.seq)
    expect(board.member('alpha')?.last_read_seq).toBe(mention2.seq)
    expect(board.member('alpha')?.last_nudged_seq).toBe(1)

    board.close()
  })

  it('includes tail_from_seq and per-member unread and last_park_blocked_seq on status and projection', async () => {
    const { board } = setupBoard()
    expect(board.status().tail_from_seq).toBe(0)

    await board.createChannel({ name: 'api', topic: 'API', by: 'coordinator' })
    await board.createChannel({ name: 'ui', topic: 'UI', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'api', by: 'coordinator' })
    await board.subscribe({ name: 'beta', channel: 'ui', by: 'coordinator' })

    const p1 = await board.append({ agent: 'coordinator', to: [], text: 'boot on main' })
    board.markRead('alpha', p1.seq)
    board.markRead('beta', p1.seq)

    await board.append({ agent: 'alpha', to: [], text: 'alpha self post on api', channel: 'api' })
    await board.append({ agent: 'coordinator', to: [], text: 'api work item', channel: 'api' })
    const p4 = await board.append({
      agent: 'coordinator',
      to: [],
      text: 'ui work item',
      channel: 'ui',
    })
    await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha check ui too',
      channel: 'ui',
    })
    board.markParkBlocked('alpha', p4.seq)

    const status = board.status()
    expect(status.head).toBe(board.head)
    expect(status.tail_from_seq).toBe(board.head)

    const alphaRow = status.members.find((m) => m.name === 'alpha')
    const betaRow = status.members.find((m) => m.name === 'beta')
    const coordRow = status.members.find((m) => m.name === 'coordinator')

    expect(alphaRow?.unread).toBe(2)
    expect(alphaRow?.last_park_blocked_seq).toBe(p4.seq)
    expect(betaRow?.unread).toBe(2)
    expect(betaRow?.last_park_blocked_seq).toBe(0)
    expect(coordRow?.unread).toBe(1)

    const parsedProjection = SwarmProjectionSnapshotSchema.parse(board.projectionSummary())
    const parsedAlpha = parsedProjection.members.find((m) => m.name === 'alpha')
    expect(parsedAlpha?.unread).toBe(2)
    expect(parsedAlpha?.last_park_blocked_seq).toBe(p4.seq)

    board.close()
  })

  it('renders compact statusMarkdown with title/swarmId fallback, stopped hint, and channels gating', async () => {
    const { board } = setupBoard()
    const posted = await board.append({ agent: 'alpha', to: [], text: 'initial slice' })
    board.transitionMember('beta', { type: 'kill' })

    expect(board.statusMarkdown()).toBe(
      [
        'swarm status (test-swarm)',
        '2 agent(s), 2 waiting',
        '- **@coordinator** (waiting), last seen —',
        `- **@alpha** (waiting), last seen #${String(posted.seq)} ${posted.message.time}`,
        'channels: #main',
        'board: local (test-swarm)',
      ].join('\n'),
    )

    board.setTitle('Release Prep')
    board.addMember({ name: 'gamma', role: 'worker', status: 'stopped' })
    await board.createChannel({ name: 'review', topic: 'Review', by: 'coordinator' })

    expect(board.statusMarkdown()).toBe(
      [
        'swarm status (Release Prep)',
        '3 agent(s), 2 waiting, 1 stopped (wake via post_message to:["@name"])',
        '- **@coordinator** (waiting), last seen —',
        `- **@alpha** (waiting), last seen #${String(posted.seq)} ${posted.message.time}`,
        '- **@gamma** (stopped), last seen —',
        'channels: #main, #review',
        'board: local (test-swarm)',
      ].join('\n'),
    )

    expect(board.statusMarkdown(undefined, { channels: false })).toBe(
      [
        'swarm status (Release Prep)',
        '3 agent(s), 2 waiting, 1 stopped (wake via post_message to:["@name"])',
        '- **@coordinator** (waiting), last seen —',
        `- **@alpha** (waiting), last seen #${String(posted.seq)} ${posted.message.time}`,
        '- **@gamma** (stopped), last seen —',
        'board: local (test-swarm)',
      ].join('\n'),
    )

    board.close()
  })

  it('renders formatMonitorStatus with conditional park blocked, channels/unread, node/last seen, and empty rows', async () => {
    const emptyDir = makeTempDir()
    const emptyBoard = new Board({ dir: emptyDir, swarmId: 'empty-swarm', workspaceRoot: emptyDir })
    expect(emptyBoard.formatMonitorStatus()).toBe(
      [
        'swarm status (board #0)',
        'head: #0',
        '| member | state | parked on | read | last post |',
        '|---|---|---|---|---|',
        'no live members',
      ].join('\n'),
    )
    emptyBoard.close()

    const { board } = setupBoard()
    board.transitionMember('beta', { type: 'kill' })
    board.transitionMember('coordinator', { type: 'park', since: 0, mentionsOnly: true })
    const p1 = await board.append({ agent: 'alpha', to: [], text: 'first post' })
    board.markRead('alpha', p1.seq)
    board.transitionMember('alpha', { type: 'park', since: p1.seq, mentionsOnly: false })

    expect(board.formatMonitorStatus()).toBe(
      [
        'swarm status (board #1)',
        'head: #1',
        'tail_from_seq: #1',
        '1 killed omitted',
        '| member | state | parked on | read | last post |',
        '|---|---|---|---|---|',
        '| @coordinator | waiting | — | #0 | — |',
        `| @alpha | waiting | anything after #1 | #1 | #${String(p1.seq)} ${p1.message.time} |`,
      ].join('\n'),
    )

    await board.createChannel({ name: 'api', topic: 'API', by: 'coordinator' })
    await board.createChannel({ name: 'ui', topic: 'UI', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'api', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'ui', by: 'coordinator' })
    const p2 = await board.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha review api',
      channel: 'api',
    })
    board.markParkBlocked('alpha', p2.seq)

    expect(board.formatMonitorStatus()).toBe(
      [
        `swarm status (board #${String(board.head)})`,
        `head: #${String(board.head)}`,
        `tail_from_seq: #${String(board.head)}`,
        '1 killed omitted',
        '| member | state | parked on | read | last post | park blocked | channels | unread |',
        '|---|---|---|---|---|---|---|---|',
        `| @coordinator | waiting | — | #0 | #${String(p2.seq)} ${p2.message.time} | — | — | 1 |`,
        `| @alpha | waiting | anything after #1 | #1 | #${String(p1.seq)} ${p1.message.time} | #${String(p2.seq)} | #api #ui | 1 |`,
      ].join('\n'),
    )

    board.markRead('alpha', p2.seq)
    const afterCatchup = board.formatMonitorStatus()
    expect(afterCatchup).not.toContain('park blocked')
    expect(afterCatchup).toContain(
      '| member | state | parked on | read | last post | channels | unread |',
    )

    const baseStatus = board.status()
    const withNode = {
      ...baseStatus,
      members: baseStatus.members.map((member, index) =>
        index === 1
          ? {
              ...member,
              node: 'remote-node-1',
              last_seen: '2026-12-10T12:00:00.000Z',
            }
          : member,
      ),
    }
    const nodeTable = board.formatMonitorStatus(withNode)
    expect(nodeTable).toContain(
      '| member | state | parked on | read | last post | channels | unread | node | last seen |',
    )
    expect(nodeTable).toContain(`| — | #${String(p2.seq)} ${p2.message.time} |`)
    expect(nodeTable).toContain('| remote-node-1 | 2026-12-10T12:00:00.000Z |')
    expect(board.formatMonitorStatus(baseStatus, { channels: false })).not.toContain('channels')

    board.close()
  })

  it('normalizes legacy inactive and failed runtime statuses on mount without widening member status', async () => {
    const dir = makeTempDir()
    const seed = new Board({ dir, swarmId: 'legacy-status-swarm', workspaceRoot: dir })
    seed.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
    })
    seed.addMember({
      name: 'legacy-inactive',
      role: 'worker',
      conversation_id: 'c1',
      status: 'waiting',
    })
    seed.addMember({
      name: 'legacy-failed',
      role: 'worker',
      conversation_id: 'c2',
      status: 'waiting',
    })
    seed.close()

    const runtimePath = join(dir, 'runtime.json')
    const rawRuntime = JSON.parse(readFileSync(runtimePath, 'utf8')) as {
      members: Record<string, Record<string, unknown>>
    }
    rawRuntime.members['legacy-inactive']!['status'] = 'inactive'
    rawRuntime.members['legacy-failed']!['status'] = 'failed'
    writeFileSync(runtimePath, `${JSON.stringify(rawRuntime, null, 2)}\n`, 'utf8')

    const board = new Board({
      dir,
      swarmId: 'legacy-status-swarm',
      workspaceRoot: dir,
      recoverOnMount: false,
    })
    expect(board.member('legacy-inactive')).toMatchObject({ status: 'waiting', phase: 'failed' })
    expect(board.member('legacy-failed')).toMatchObject({ status: 'waiting', phase: 'failed' })

    const posted = await board.append({
      agent: 'coordinator',
      to: ['@legacy-inactive', '@legacy-failed'],
      text: '@legacy-inactive @legacy-failed check',
    })
    expect(posted.warnings).toEqual([])
    board.close()
  })

  it('probes persisted swarm status without creating missing directories and classifies mount recovery buckets while preserving live workers', () => {
    const parent = makeTempDir()
    const missingDir = join(parent, 'does-not-exist')
    expect(readPersistedSwarmStatus(missingDir)).toBe('missing')
    expect(existsSync(missingDir)).toBe(false)

    const boardDir = join(parent, 'swarm-mount-buckets')
    const seed = new Board({ dir: boardDir, swarmId: 'mount-buckets', workspaceRoot: parent })
    expect(seed.mountRecovery).toEqual({
      recovered: false,
      mutated: false,
      interrupted: [],
      waiting: [],
      paused: [],
      live: [],
      hasStoppedWorkers: false,
    })
    seed.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'root',
      status: 'waiting',
      boardToolsUnlocked: false,
    })
    seed.addMember({
      name: 'worker-working',
      role: 'worker',
      conversation_id: 's-working',
      dsh_session_id: 's-working',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
    })
    seed.addMember({
      name: 'worker-paused',
      role: 'worker',
      conversation_id: 's-paused',
      dsh_session_id: 's-paused',
      status: 'waiting',
      phase: 'paused',
      paused: true,
    })
    seed.addMember({
      name: 'worker-waiting',
      role: 'worker',
      conversation_id: 's-waiting',
      dsh_session_id: 's-waiting',
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 3,
      last_read_seq: 3,
    })
    seed.addMember({
      name: 'worker-live-run',
      role: 'worker',
      conversation_id: 's-live-run',
      dsh_session_id: 's-live-run',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
    })
    seed.addMember({
      name: 'worker-live-idle',
      role: 'worker',
      conversation_id: 's-live-idle',
      dsh_session_id: 's-live-idle',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      last_read_seq: 5,
    })
    seed.addMember({
      name: 'worker-killed',
      role: 'worker',
      conversation_id: 's-killed',
      dsh_session_id: 's-killed',
      status: 'stopped',
      phase: 'killed',
      killed: true,
    })
    expect(readPersistedSwarmStatus(boardDir)).toBe('unfinished')
    const lastActivity = Math.max(...seed.allMembers().map((m) => Date.parse(m.updated_at)))
    seed.close()

    const liveMemberStates = new Map<string, 'idle' | 'running'>([
      ['s-live-run', 'running'],
      ['s-live-idle', 'idle'],
    ])
    const mounted = new Board({
      dir: boardDir,
      swarmId: 'mount-buckets',
      workspaceRoot: parent,
      liveMemberStates,
    })
    expect(mounted.mountRecovery).toEqual({
      lastActivity,
      recovered: true,
      mutated: true,
      interrupted: ['worker-working'],
      waiting: ['worker-waiting'],
      paused: ['worker-paused'],
      live: ['worker-live-run', 'worker-live-idle'],
      hasStoppedWorkers: true,
    })
    expect(mounted.member('worker-working')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      wake_mode: 'mentions',
      wait_since: 0,
      paused: false,
    })
    expect(mounted.member('worker-paused')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
      paused: false,
    })
    expect(mounted.member('worker-waiting')).toMatchObject({
      status: 'stopped',
      phase: 'stopped',
    })
    expect(mounted.member('worker-live-run')).toMatchObject({
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      paused: false,
    })
    expect(mounted.member('worker-live-idle')).toMatchObject({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 5,
      paused: false,
    })
    expect(mounted.member('coordinator')?.boardToolsUnlocked).toBe(true)

    mounted.setFinished(true)
    expect(readPersistedSwarmStatus(boardDir)).toBe('finished')
    mounted.close()

    const finishedMount = new Board({
      dir: boardDir,
      swarmId: 'mount-buckets',
      workspaceRoot: parent,
    })
    expect(finishedMount.mountRecovery).toEqual({
      recovered: false,
      mutated: false,
      interrupted: [],
      waiting: [],
      paused: [],
      live: [],
      hasStoppedWorkers: false,
    })
    finishedMount.close()
  })

  it('syncs a persisted working coordinator to waiting on offline or idle mount while keeping running coordinators working', () => {
    const parent = makeTempDir()
    const boardDir = join(parent, 'swarm-coord-recovery')
    const seed = new Board({ dir: boardDir, swarmId: 'coord-recovery', workspaceRoot: parent })
    seed.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'root-coord',
      dsh_session_id: 'root-coord',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      last_read_seq: 4,
      boardToolsUnlocked: false,
    })
    seed.transitionMember('coordinator', { type: 'mark_unlock_pending' })
    seed.close()

    const mountedRunning = new Board({
      dir: boardDir,
      swarmId: 'coord-recovery',
      workspaceRoot: parent,
      liveMemberStates: new Map([['root-coord', 'running']]),
    })
    expect(mountedRunning.mountRecovery.recovered).toBe(true)
    expect(mountedRunning.mountRecovery.mutated).toBe(true)
    expect(mountedRunning.member('coordinator')).toMatchObject({
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
      wait_since: 0,
      boardToolsUnlocked: true,
      board_tools_unlock_pending: false,
    })
    mountedRunning.close()

    const mountedIdle = new Board({
      dir: boardDir,
      swarmId: 'coord-recovery',
      workspaceRoot: parent,
      liveMemberStates: new Map([['root-coord', 'idle']]),
    })
    expect(mountedIdle.mountRecovery.recovered).toBe(true)
    expect(mountedIdle.mountRecovery.mutated).toBe(true)
    expect(mountedIdle.member('coordinator')).toMatchObject({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 4,
      boardToolsUnlocked: true,
    })
    mountedIdle.close()

    const mountedSteady = new Board({
      dir: boardDir,
      swarmId: 'coord-recovery',
      workspaceRoot: parent,
    })
    expect(mountedSteady.mountRecovery.recovered).toBe(true)
    expect(mountedSteady.mountRecovery.mutated).toBe(false)
    expect(mountedSteady.member('coordinator')).toMatchObject({
      status: 'waiting',
      phase: 'waiting',
      wake_mode: 'mentions',
      wait_since: 4,
    })
    mountedSteady.close()
  })

  it('derives fallback swarmId cross-platform via pathBasename and falls back to swarm on root paths', () => {
    const parent = makeTempDir()
    const trailingBoard = new Board({
      dir: `${join(parent, 'trailing-swarm')}///`,
      workspaceRoot: parent,
    })
    expect(trailingBoard.swarmId).toBe('trailing-swarm')
    trailingBoard.close()

    const rootBoard = new Board({
      dir: '/',
      workspaceRoot: parent,
      readOnly: true,
      recoverOnMount: false,
    })
    expect(rootBoard.swarmId).toBe('swarm')
    rootBoard.close()

    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const winBoard = new Board({
        dir: join(parent, 'win\\nested\\alpha-swarm\\\\'),
        workspaceRoot: parent,
      })
      expect(winBoard.swarmId).toBe('alpha-swarm')
      winBoard.close()
    } finally {
      platformSpy.mockRestore()
    }
  })

  it('deduplicates active mounted boards and cleans up on close across symlinked paths', () => {
    const parent = makeTempDir()
    const realParent = join(parent, 'real-parent')
    const linkParent = join(parent, 'link-parent')
    mkdirSync(realParent)
    symlinkSync(realParent, linkParent)

    const linkBoardDir = join(linkParent, 'fresh-board')
    const realBoardDir = join(realParent, 'fresh-board')

    const primary = new Board({ dir: linkBoardDir, swarmId: 'alias-swarm', workspaceRoot: parent })
    expect(primary.dir).toBe(linkBoardDir)
    primary.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
    })
    primary.addMember({
      name: 'alpha',
      role: 'worker',
      conversation_id: 'c1',
      status: 'working',
      phase: 'running',
      wake_mode: 'working',
    })

    expect(
      () => new Board({ dir: realBoardDir, swarmId: 'alias-swarm', workspaceRoot: parent }),
    ).toThrow(/locked/i)

    const reader = new Board({
      dir: realBoardDir,
      swarmId: 'alias-swarm',
      workspaceRoot: parent,
      readOnly: true,
    })
    expect(reader.member('alpha')?.status).toBe('working')
    reader.close()

    primary.close()

    const remounted = new Board({
      dir: realBoardDir,
      swarmId: 'alias-swarm',
      workspaceRoot: parent,
    })
    expect(remounted.mountRecovery.recovered).toBe(true)
    expect(remounted.mountRecovery.mutated).toBe(true)
    expect(remounted.member('alpha')?.status).toBe('stopped')
    remounted.close()
  })

  it('deduplicates active mounted boards and cleans up on close across case-variant paths', async () => {
    const parent = makeTempDir()
    const canonicalDir = resolve(join(parent, 'case-board'))
    const variantDir = resolve(join(parent, 'CASE-BOARD'))
    const normalizeCasePath = <T extends nodeFs.PathLike>(targetPath: T): T => {
      if (typeof targetPath !== 'string') return targetPath
      if (targetPath === variantDir) return canonicalDir as T
      if (targetPath.startsWith(`${variantDir}${sep}`)) {
        return `${canonicalDir}${targetPath.slice(variantDir.length)}` as T
      }
      return targetPath
    }

    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFs>()
      const rewritePathOrFd = <T extends nodeFs.PathOrFileDescriptor>(target: T): T =>
        typeof target === 'string' ? normalizeCasePath(target) : target
      return {
        ...actual,
        existsSync: (targetPath: Parameters<typeof actual.existsSync>[0]) =>
          actual.existsSync(normalizeCasePath(targetPath)),
        mkdirSync: (
          targetPath: Parameters<typeof actual.mkdirSync>[0],
          options?: Parameters<typeof actual.mkdirSync>[1],
        ) => actual.mkdirSync(normalizeCasePath(targetPath), options),
        readFileSync: ((
          targetPath: nodeFs.PathOrFileDescriptor,
          options?:
            | {
                readonly encoding?: BufferEncoding | null | undefined
                readonly flag?: string | undefined
              }
            | BufferEncoding
            | null,
        ) =>
          options == null
            ? actual.readFileSync(rewritePathOrFd(targetPath))
            : typeof options === 'string'
              ? actual.readFileSync(rewritePathOrFd(targetPath), options)
              : actual.readFileSync(
                  rewritePathOrFd(targetPath),
                  options,
                )) as typeof actual.readFileSync,
        writeFileSync: (
          targetPath: Parameters<typeof actual.writeFileSync>[0],
          data: Parameters<typeof actual.writeFileSync>[1],
          options?: Parameters<typeof actual.writeFileSync>[2],
        ) => actual.writeFileSync(rewritePathOrFd(targetPath), data, options),
        appendFileSync: (
          targetPath: Parameters<typeof actual.appendFileSync>[0],
          data: Parameters<typeof actual.appendFileSync>[1],
          options?: Parameters<typeof actual.appendFileSync>[2],
        ) => actual.appendFileSync(rewritePathOrFd(targetPath), data, options),
        renameSync: (
          fromPath: Parameters<typeof actual.renameSync>[0],
          toPath: Parameters<typeof actual.renameSync>[1],
        ) => actual.renameSync(normalizeCasePath(fromPath), normalizeCasePath(toPath)),
        unlinkSync: (targetPath: Parameters<typeof actual.unlinkSync>[0]) =>
          actual.unlinkSync(normalizeCasePath(targetPath)),
        rmSync: (
          targetPath: Parameters<typeof actual.rmSync>[0],
          options?: Parameters<typeof actual.rmSync>[1],
        ) => actual.rmSync(normalizeCasePath(targetPath), options),
        realpathSync: Object.assign(
          (
            targetPath: Parameters<typeof actual.realpathSync>[0],
            options?: Parameters<typeof actual.realpathSync>[1],
          ) => actual.realpathSync(normalizeCasePath(targetPath), options),
          {
            native: (
              targetPath: Parameters<typeof actual.realpathSync.native>[0],
              options?: Parameters<typeof actual.realpathSync.native>[1],
            ) => actual.realpathSync.native(normalizeCasePath(targetPath), options),
          },
        ),
      }
    })

    let primary: Board | undefined
    let alias: Board | undefined
    let stillMounted: Board | undefined
    let remounted: Board | undefined
    try {
      const { Board: IsolatedBoard } = await import('@host/board')
      primary = new IsolatedBoard({
        dir: canonicalDir,
        swarmId: 'case-swarm',
        workspaceRoot: parent,
      })
      expect(primary.dir).toBe(canonicalDir)
      primary.addMember({
        name: 'coordinator',
        role: 'coordinator',
        conversation_id: 'c0',
        status: 'waiting',
      })
      primary.addMember({
        name: 'alpha',
        role: 'worker',
        conversation_id: 'c1',
        status: 'working',
        phase: 'running',
        wake_mode: 'working',
      })

      expect(
        () =>
          new IsolatedBoard({
            dir: variantDir,
            swarmId: 'case-swarm',
            workspaceRoot: parent,
          }),
      ).toThrow(/locked/i)
      const caseReader = new IsolatedBoard({
        dir: variantDir,
        swarmId: 'case-swarm',
        workspaceRoot: parent,
        readOnly: true,
      })
      expect(caseReader.member('alpha')?.status).toBe('working')
      caseReader.close()
      alias = undefined
      stillMounted = undefined

      primary.close()

      remounted = new IsolatedBoard({
        dir: variantDir,
        swarmId: 'case-swarm',
        workspaceRoot: parent,
      })
      expect(remounted.mountRecovery.recovered).toBe(true)
      expect(remounted.mountRecovery.mutated).toBe(true)
      expect(remounted.member('alpha')?.status).toBe('stopped')
      remounted.close()
    } finally {
      remounted?.close()
      stillMounted?.close()
      alias?.close()
      primary?.close()
      vi.doUnmock('node:fs')
      vi.resetModules()
    }
  })

  it('persists members.json, runtime.json, and view.json via collision-free atomic writes and cleans up failed writes', async () => {
    const dir = makeTempDir()
    const renameCalls: Array<{ readonly fromPath: string; readonly toPath: string }> = []
    let failViewOnce = false
    let failRuntimeAlways = false

    vi.useFakeTimers({ toFake: ['Date'], now: 1_700_000_000_000 })
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFs>()
      return {
        ...actual,
        renameSync: (
          fromPath: Parameters<typeof actual.renameSync>[0],
          toPath: Parameters<typeof actual.renameSync>[1],
        ) => {
          const from = String(fromPath)
          const to = String(toPath)
          renameCalls.push({ fromPath: from, toPath: to })
          if (failViewOnce && to.endsWith('view.json')) {
            failViewOnce = false
            throw Object.assign(new Error('EBUSY: view locked'), { code: 'EBUSY' })
          }
          if (failRuntimeAlways && to.endsWith('runtime.json')) {
            throw Object.assign(new Error('EIO: runtime write failed'), { code: 'EIO' })
          }
          return actual.renameSync(fromPath, toPath)
        },
      }
    })

    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const { Board: IsolatedBoard } = await import('@host/board')
      const board = new IsolatedBoard({ dir, swarmId: 'atomic-board', workspaceRoot: dir })
      try {
        expect(renameCalls.filter((call) => call.toPath === board.membersFile)).toHaveLength(1)
        board.setTitle('Phase One')
        board.setTitle('Phase Two')
        board.setFinished(true)

        failViewOnce = true
        board.writeOverviewViewAtomic({
          version: 1,
          as_of_seq: 1,
          updated_at: '2026-12-10T04:00:00.000Z',
          headline: 'Atomic View',
          phase: { label: 'Build', index: 1, total: 2 },
          goal: { title: 'Goal', line: 'Line' },
          running_summary: 'Summary',
          threads: [],
          workstreams: [],
          attention: [],
          milestones: [],
          risks: [],
          now: { coordinator: 'Active' },
        })

        const membersRenameTemps = renameCalls
          .filter((call) => call.toPath === board.membersFile)
          .map((call) => call.fromPath)
        expect(membersRenameTemps).toHaveLength(3)
        expect(new Set(membersRenameTemps).size).toBe(3)
        expect(renameCalls.some((call) => call.toPath === board.runtimeFile)).toBe(true)
        expect(renameCalls.filter((call) => call.toPath === board.viewFile)).toHaveLength(2)

        expect(JSON.parse(readFileSync(board.membersFile, 'utf8'))).toMatchObject({
          title: 'Phase Two',
        })
        expect(JSON.parse(readFileSync(board.runtimeFile, 'utf8'))).toMatchObject({
          finished: true,
        })
        expect(board.readOverviewView()?.headline).toBe('Atomic View')

        failRuntimeAlways = true
        expect(() => board.setFinished(false)).toThrow('EIO: runtime write failed')
        expect(JSON.parse(readFileSync(board.runtimeFile, 'utf8'))).toMatchObject({
          finished: true,
        })
        expect(readdirSync(dir).filter((entry) => entry.endsWith('.tmp'))).toEqual([])
        expect(
          readdirSync(join(dir, 'swarm_view')).filter((entry) => entry.endsWith('.tmp')),
        ).toEqual([])
      } finally {
        board.close()
      }
    } finally {
      platformSpy.mockRestore()
      vi.doUnmock('node:fs')
      vi.useRealTimers()
      vi.resetModules()
    }
  })

  it('ignores a missing notification for a live Stage file without publishing a change', () => {
    const dir = makeTempDir()
    const workspaceRoot = makeTempDir()
    const board = new Board({ dir, swarmId: 'live-target', workspaceRoot })
    try {
      writeFileSync(join(workspaceRoot, 'live.png'), 'present')
      const { artifact, snapshot } = board.upsertStageArtifact({
        member: 'alpha',
        workspaceMode: 'inherit',
        dedupeKey: 'inherit:live.png',
        target: 'live.png',
        kind: 'image',
      })
      const changed = vi.fn()
      board.onStageChange(changed)
      expect(board.handleStageTargetMissing(artifact.dedupeKey)).toBe(false)
      expect(board.stageSnapshot()).toEqual(snapshot)
      expect(changed).not.toHaveBeenCalled()
    } finally {
      board.close()
    }
  })

  it('persists stage.json atomically, deduplicates by canonical key, and emits onStageChange without writing board.jsonl', () => {
    const { board, dir } = setupBoard()
    const privateRoot = makeTempDir()
    board.updateMemberMetadata('alpha', {
      workspace: { kind: 'share', path: privateRoot, owned: true },
    })
    mkdirSync(join(privateRoot, 'dist'))
    const nebula = join(privateRoot, 'dist', 'nebula.html')
    writeFileSync(nebula, '<h1>Nebula</h1>')
    const stageEvents: Array<ReturnType<Board['stageSnapshot']>> = []
    const postSpy = vi.fn()
    const changeSpy = vi.fn()
    const unsubStage = board.onStageChange((snap) => stageEvents.push(snap))
    board.onPost(postSpy)
    board.onChange(changeSpy)

    expect(board.stageFile).toBe(join(dir, 'stage.json'))
    expect(board.stageSnapshot()).toEqual({
      swarmId: 'test-swarm',
      head: 0,
      stageVersion: 0,
      artifacts: [],
    })

    const first = board.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'share',
      dedupeKey: 'share:@alpha:dist/nebula.html',
      target: 'dist/nebula.html',
      title: 'Nebula v1',
      kind: 'html',
    })
    expect(first.artifact.revision).toBe(1)
    expect(first.artifact.seq).toBe(0)
    expect(first.artifact.workspaceReleased).toBe(false)
    expect(existsSync(board.stageFile)).toBe(true)
    expect(existsSync(board.boardFile)).toBe(false)
    expect(postSpy).not.toHaveBeenCalled()
    expect(changeSpy).not.toHaveBeenCalled()
    expect(stageEvents).toHaveLength(1)

    writeFileSync(nebula, '<h1>Nebula updated</h1>')
    const second = board.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'share',
      dedupeKey: 'share:@alpha:dist/nebula.html',
      target: 'dist/nebula.html',
      kind: 'html',
    })
    expect(second.artifact.id).toBe(first.artifact.id)
    expect(second.artifact.revision).toBe(2)
    expect(second.artifact.title).toBe('Nebula v1')
    expect(board.stageSnapshot().artifacts).toHaveLength(1)
    expect(stageEvents).toHaveLength(2)

    const third = board.upsertStageArtifact({
      member: 'beta',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:http://localhost:5173',
      target: 'http://localhost:5173',
      title: 'Preview Server',
      kind: 'localhost',
    })
    expect(third.artifact.id).not.toBe(first.artifact.id)
    expect(board.stageSnapshot().artifacts.map((item) => item.id)).toEqual([
      first.artifact.id,
      third.artifact.id,
    ])

    unsubStage()
    board.close()

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir, readOnly: true })
    expect(reloaded.stageSnapshot().artifacts).toHaveLength(2)
    expect(reloaded.stageSnapshot().artifacts[0]?.revision).toBe(2)
    reloaded.close()
  })

  it('hydrates the root read-only without substituting same-name files for a killed member’s artifacts', () => {
    const dir = makeTempDir()
    const ws = makeTempDir()
    const board = new Board({ dir, swarmId: 'cold-stage-board', workspaceRoot: ws })
    board.addMember({
      name: 'coordinator',
      role: 'coordinator',
      conversation_id: 'c0',
      status: 'waiting',
      workspace: { kind: 'inherit', path: ws, owned: false },
    })
    board.addMember({
      name: 'webgl',
      role: 'worker',
      conversation_id: 'c1',
      status: 'waiting',
      workspace: { kind: 'share', path: join(dir, 'ws-webgl'), owned: true },
    })
    mkdirSync(join(ws, 'preview'), { recursive: true })
    writeFileSync(join(ws, 'preview', 'merged.html'), '<h1>Unrelated</h1>', 'utf8')
    writeFileSync(join(ws, 'preview', 'live.html'), '<h1>Original</h1>')
    const inherited = board.upsertStageArtifact({
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:preview/live.html',
      target: 'preview/live.html',
      kind: 'html',
    })
    const privatePreview = join(dir, 'ws-webgl', 'preview')
    mkdirSync(privatePreview, { recursive: true })
    writeFileSync(join(privatePreview, 'merged.html'), '<h1>Private</h1>')
    writeFileSync(join(privatePreview, 'unmerged.html'), '<h1>Unmerged</h1>')
    const merged = board.upsertStageArtifact({
      member: 'webgl',
      workspaceMode: 'share',
      dedupeKey: 'share:@webgl:preview/merged.html',
      target: 'preview/merged.html',
      kind: 'html',
    })
    const unmerged = board.upsertStageArtifact({
      member: 'webgl',
      workspaceMode: 'share',
      dedupeKey: 'share:@webgl:preview/unmerged.html',
      target: 'preview/unmerged.html',
      kind: 'html',
    })
    expect(board.stageSnapshot().artifacts.map((item) => item.id)).toEqual([
      inherited.artifact.id,
      merged.artifact.id,
      unmerged.artifact.id,
    ])
    board.transitionMember('webgl', { type: 'kill' })
    expect(board.stageArtifact(merged.artifact.id)).toBeNull()
    expect(board.stageArtifact(unmerged.artifact.id)).toBeNull()
    board.close()
    const diskBefore = readFileSync(board.stageFile, 'utf8')
    expect(diskBefore).toContain(merged.artifact.id)
    expect(diskBefore).toContain(unmerged.artifact.id)

    const cold = new Board({ dir, swarmId: 'cold-stage-board', readOnly: true })
    expect(cold.workspaceRoot).toBe(resolve(ws))
    const artifacts = cold.stageSnapshot().artifacts
    expect(artifacts.map((item) => item.id)).toEqual([inherited.artifact.id])
    expect(artifacts[0]?.workspaceReleased).toBe(false)
    expect(cold.stageArtifact(merged.artifact.id)).toBeNull()
    expect(artifacts.find((item) => item.id === unmerged.artifact.id)).toBeUndefined()
    expect(cold.stageArtifact(unmerged.artifact.id)).toBeNull()

    expect(cold.refreshStageReleaseState()).toBe(false)
    expect(readFileSync(cold.stageFile, 'utf8')).toBe(diskBefore)
    rmSync(join(ws, 'preview', 'live.html'))
    expect(cold.refreshStageReleaseState()).toBe(true)
    expect(cold.stageArtifact(inherited.artifact.id)).toBeNull()
    expect(cold.stageArtifact(merged.artifact.id)).toBeNull()
    expect(readFileSync(cold.stageFile, 'utf8')).toBe(diskBefore)
    cold.close()
  })

  it('supports single-artifact lookup, readOnly upsert guard, title normalization, vanished isolated release, and fail-closed cold workspaceRoot', () => {
    const missingReadOnlyDir = join(makeTempDir(), 'never-created-board-dir')
    const emptyCold = new Board({
      dir: missingReadOnlyDir,
      swarmId: 'cold-missing',
      readOnly: true,
    })
    expect(existsSync(missingReadOnlyDir)).toBe(false)
    expect(emptyCold.workspaceRoot).toBe('')
    expect(emptyCold.stageArtifact('art-missing')).toBeNull()
    expect(() =>
      emptyCold.upsertStageArtifact({
        member: 'coordinator',
        workspaceMode: 'inherit',
        dedupeKey: 'inherit:a.png',
        target: 'a.png',
        kind: 'image',
      }),
    ).toThrow(/read-only/i)
    emptyCold.close()

    const { board, dir } = setupBoard()
    const shareWs = join(dir, 'ws-alpha-share')
    mkdirSync(join(shareWs, 'renders'), { recursive: true })
    mkdirSync(join(dir, 'renders'), { recursive: true })
    writeFileSync(join(dir, 'renders', 'scene.html'), '<h1>Different workspace</h1>')
    board.addMember({
      name: 'sharer',
      role: 'worker',
      conversation_id: 'cs1',
      status: 'waiting',
      workspace: { kind: 'share', path: shareWs, owned: true },
    })

    const longTitle = `Line1\nLine2\t\x00${'x'.repeat(150)}`
    const upserted = board.upsertStageArtifact({
      member: 'sharer',
      workspaceMode: 'share',
      dedupeKey: 'share:@sharer:renders/scene.html',
      target: 'renders/scene.html',
      title: longTitle,
      kind: 'html',
    })
    expect(upserted.artifact.title.length).toBe(120)
    expect(upserted.artifact.title.startsWith('Line1 Line2 ')).toBe(true)
    expect(Array.from(upserted.artifact.title).some((ch) => ch.charCodeAt(0) < 32)).toBe(false)

    expect(board.stageArtifact(upserted.artifact.id)).toBeNull()
    expect(board.stageSnapshot().artifacts).toEqual([])
    writeFileSync(join(shareWs, 'renders', 'scene.html'), '<h1>Private scene</h1>')
    const lookupLive = board.stageArtifact(upserted.artifact.id)
    expect(lookupLive?.id).toBe(upserted.artifact.id)
    expect(lookupLive?.workspaceReleased).toBe(false)

    rmSync(shareWs, { recursive: true, force: true })
    const lookupVanished = board.stageArtifact(upserted.artifact.id)
    expect(lookupVanished).toBeNull()
    expect(board.stageArtifact('art-does-not-exist')).toBeNull()
    board.close()
  })

  it('preserves explicit provenance across refresh, reconciles inherit disk state on load and refresh, and handles live target missing', () => {
    const dir = makeTempDir()
    const ws = makeTempDir()
    const stageEvents: Array<ReturnType<Board['stageSnapshot']>> = []
    const board = new Board({ dir, swarmId: 'stage-provenance', workspaceRoot: ws })
    const unsub = board.onStageChange((snap) => stageEvents.push(snap))

    const pub = board.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:deliverable.png',
      target: 'deliverable.png',
      title: 'Deliverable',
      kind: 'image',
    })
    expect(pub.artifact.source).toBe('publish')
    expect(pub.artifact.explicit).toBe(true)

    const refreshedPub = board.upsertStageArtifact({
      source: 'refresh',
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:deliverable.png',
      target: 'deliverable.png',
      kind: 'image',
    })
    expect(refreshedPub.artifact.source).toBe('refresh')
    expect(refreshedPub.artifact.explicit).toBe(true)
    expect(refreshedPub.artifact.revision).toBe(2)

    const disc = board.upsertStageArtifact({
      source: 'refresh',
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:scratch.png',
      target: 'scratch.png',
      kind: 'image',
    })
    expect(disc.artifact.source).toBe('discovery')
    expect(disc.artifact.explicit).toBeUndefined()

    const promoted = board.upsertStageArtifact({
      source: 'discovery',
      explicit: true,
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:curated.png',
      target: 'curated.png',
      kind: 'image',
    })
    expect(promoted.artifact.source).toBe('discovery')
    expect(promoted.artifact.explicit).toBe(true)

    expect(board.stageSnapshot().artifacts).toHaveLength(3)

    const local = board.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:http://localhost:4173',
      target: 'http://localhost:4173',
      kind: 'localhost',
    })
    expect(board.handleStageTargetMissing('inherit:missing-key')).toBe(false)
    expect(board.handleStageTargetMissing(local.artifact.dedupeKey)).toBe(false)

    const share = board.upsertStageArtifact({
      member: 'alpha',
      workspaceMode: 'share',
      dedupeKey: 'share:@alpha:isolated.png',
      target: 'isolated.png',
      kind: 'image',
    })
    const versionBeforeShareMissing = board.stageSnapshot().stageVersion ?? 0
    expect(board.handleStageTargetMissing(share.artifact.dedupeKey)).toBe(true)
    expect(board.stageSnapshot().stageVersion).toBe(versionBeforeShareMissing + 1)
    expect(board.stageArtifact(share.artifact.id)).toBeNull()

    const eventsBeforeMissing = stageEvents.length
    const versionBeforeDiscMissing = board.stageSnapshot().stageVersion ?? 0
    expect(board.handleStageTargetMissing(disc.artifact.dedupeKey)).toBe(true)
    expect(stageEvents).toHaveLength(eventsBeforeMissing + 1)
    expect(stageEvents.at(-1)?.stageVersion).toBe(versionBeforeDiscMissing + 1)
    expect(board.stageArtifact(disc.artifact.id)).toBeNull()

    const versionBeforePubMissing = board.stageSnapshot().stageVersion ?? 0
    expect(board.handleStageTargetMissing(pub.artifact.dedupeKey)).toBe(true)
    expect(board.handleStageTargetMissing(pub.artifact.dedupeKey)).toBe(false)
    expect(board.stageSnapshot().stageVersion).toBe(versionBeforePubMissing + 1)
    expect(board.stageArtifact(pub.artifact.id)).toBeNull()

    const reupserted = board.upsertStageArtifact({
      source: 'refresh',
      member: 'coordinator',
      workspaceMode: 'inherit',
      dedupeKey: 'inherit:deliverable.png',
      target: 'deliverable.png',
      kind: 'image',
    })
    expect(reupserted.artifact.explicit).toBeUndefined()
    expect(reupserted.artifact.fileMissing).toBeUndefined()
    expect(reupserted.artifact.source).toBe('discovery')

    writeFileSync(join(ws, 'deliverable.png'), 'png-bytes', 'utf8')
    writeFileSync(join(ws, 'curated.png'), 'curated-bytes', 'utf8')
    const versionBeforeRestart = board.stageSnapshot().stageVersion ?? 0
    expect(versionBeforeRestart).toBeGreaterThan(0)
    unsub()
    board.close()

    const reopened = new Board({ dir, swarmId: 'stage-provenance', workspaceRoot: ws })
    expect(reopened.stageSnapshot().stageVersion).toBe(versionBeforeRestart)
    reopened.close()

    const legacyDir = makeTempDir()
    const legacyWs = makeTempDir()
    writeFileSync(join(legacyWs, 'reappeared.png'), 'back', 'utf8')
    mkdirSync(join(legacyWs, 'SwarmBeat-Case/Bow/.capture'), { recursive: true })
    mkdirSync(join(legacyWs, 'work/stage_placeholder_shots'), { recursive: true })
    mkdirSync(join(legacyWs, 'work/stage_v1_tmp'), { recursive: true })
    mkdirSync(join(legacyWs, 'SwarmBeat-Case/Bow/reference'), { recursive: true })
    mkdirSync(join(legacyWs, '参考小说/原文摘存/截图缓存/上朝第一天吃瓜'), { recursive: true })
    writeFileSync(join(legacyWs, 'SwarmBeat-Case/Bow/.capture/review.png'), 'noise', 'utf8')
    writeFileSync(join(legacyWs, 'work/stage_placeholder_shots/01.png'), 'noise', 'utf8')
    writeFileSync(join(legacyWs, 'work/stage_v1_tmp/01.png'), 'noise', 'utf8')
    writeFileSync(join(legacyWs, 'SwarmBeat-Case/Bow/reference/ref.png'), 'noise', 'utf8')
    writeFileSync(
      join(legacyWs, '参考小说/原文摘存/截图缓存/上朝第一天吃瓜/第005章_12.webp'),
      'noise',
      'utf8',
    )
    writeFileSync(join(legacyWs, 'corrupt_after.html'), 'noise', 'utf8')
    writeFileSync(
      join(legacyDir, 'stage.json'),
      JSON.stringify({
        version: 1,
        artifacts: [
          {
            id: 'leg-pub',
            source: 'publish',
            dedupeKey: 'inherit:gone-pub.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'gone-pub.png',
            title: 'Gone Pub',
            kind: 'image',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-disc',
            source: 'discovery',
            dedupeKey: 'inherit:gone-disc.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'gone-disc.png',
            title: 'Gone Disc',
            kind: 'image',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-ref',
            source: 'refresh',
            dedupeKey: 'inherit:gone-ref.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'gone-ref.png',
            title: 'Gone Ref',
            kind: 'image',
            revision: 2,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-back',
            explicit: true,
            fileMissing: true,
            source: 'refresh',
            dedupeKey: 'inherit:reappeared.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'reappeared.png',
            title: 'Reappeared',
            kind: 'image',
            revision: 2,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-noise-cap',
            source: 'discovery',
            dedupeKey: 'inherit:SwarmBeat-Case/Bow/.capture/review.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'SwarmBeat-Case/Bow/.capture/review.png',
            title: 'review.png',
            kind: 'image',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-noise-ph',
            source: 'discovery',
            dedupeKey: 'inherit:work/stage_placeholder_shots/01.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'work/stage_placeholder_shots/01.png',
            title: '01.png',
            kind: 'image',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-noise-tmp',
            source: 'refresh',
            dedupeKey: 'inherit:work/stage_v1_tmp/01.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'work/stage_v1_tmp/01.png',
            title: '01.png',
            kind: 'image',
            revision: 2,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-noise-ref',
            source: 'discovery',
            dedupeKey: 'inherit:SwarmBeat-Case/Bow/reference/ref.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'SwarmBeat-Case/Bow/reference/ref.png',
            title: 'ref.png',
            kind: 'image',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-noise-corrupt',
            source: 'discovery',
            dedupeKey: 'inherit:corrupt_after.html',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'corrupt_after.html',
            title: 'corrupt_after.html',
            kind: 'html',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-noise-zh-cache',
            source: 'discovery',
            dedupeKey: 'inherit:参考小说/原文摘存/截图缓存/上朝第一天吃瓜/第005章_12.webp',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: '参考小说/原文摘存/截图缓存/上朝第一天吃瓜/第005章_12.webp',
            title: '第005章_12.webp',
            kind: 'image',
            revision: 1,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
          {
            id: 'leg-explicit-cap',
            explicit: true,
            source: 'refresh',
            dedupeKey: 'inherit:SwarmBeat-Case/Bow/.capture/review.png',
            member: 'alpha',
            workspaceMode: 'inherit',
            target: 'SwarmBeat-Case/Bow/.capture/review.png',
            title: 'Explicit Capture',
            kind: 'image',
            revision: 2,
            seq: 1,
            updatedAt: '2026-12-19T00:00:00.000Z',
            workspaceReleased: false,
          },
        ],
      }),
      'utf8',
    )

    const diskBeforeReadOnly = readFileSync(join(legacyDir, 'stage.json'), 'utf8')
    const roLegacy = new Board({
      dir: legacyDir,
      swarmId: 'legacy-ro',
      workspaceRoot: legacyWs,
      readOnly: true,
    })
    expect(roLegacy.stageSnapshot().stageVersion).toBe(0)
    expect(roLegacy.stageSnapshot().artifacts.map((a) => a.id)).toEqual([
      'leg-back',
      'leg-explicit-cap',
    ])
    expect(roLegacy.stageArtifact('leg-pub')).toBeNull()
    expect(roLegacy.stageArtifact('leg-back')?.fileMissing).toBeUndefined()
    expect(readFileSync(join(legacyDir, 'stage.json'), 'utf8')).toBe(diskBeforeReadOnly)
    roLegacy.close()

    const rwLegacy = new Board({
      dir: legacyDir,
      swarmId: 'legacy-rw',
      workspaceRoot: legacyWs,
    })
    const persistedAfterLoad = JSON.parse(readFileSync(join(legacyDir, 'stage.json'), 'utf8')) as {
      readonly stageVersion?: number
      readonly artifacts: Array<{ readonly id: string; readonly fileMissing?: boolean }>
    }
    expect(persistedAfterLoad.stageVersion).toBe(1)
    expect(persistedAfterLoad.artifacts.map((a) => a.id)).toEqual(['leg-back', 'leg-explicit-cap'])
    expect(
      persistedAfterLoad.artifacts.find((a) => a.id === 'leg-back')?.fileMissing,
    ).toBeUndefined()
    rwLegacy.close()
  })

  it('prunes missing files inside live share workspaces on load and refresh, and preserves stageVersion on malformed manifest entries', () => {
    const dir = makeTempDir()
    const ws = makeTempDir()
    const shareWs = join(dir, 'ws-share-live')
    mkdirSync(join(shareWs, 'renders'), { recursive: true })
    writeFileSync(join(shareWs, 'renders', 'kept.png'), 'png', 'utf8')
    writeFileSync(join(shareWs, 'renders', 'gone-explicit.png'), 'png', 'utf8')

    const board = new Board({ dir, swarmId: 'share-prune', workspaceRoot: ws })
    board.addMember({
      name: 'artist',
      role: 'worker',
      conversation_id: 'ca1',
      status: 'waiting',
      workspace: { kind: 'share', path: shareWs, owned: true },
    })
    const kept = board.upsertStageArtifact({
      member: 'artist',
      workspaceMode: 'share',
      dedupeKey: 'share:@artist:renders/kept.png',
      target: 'renders/kept.png',
      kind: 'image',
    })
    const goneExplicit = board.upsertStageArtifact({
      member: 'artist',
      workspaceMode: 'share',
      dedupeKey: 'share:@artist:renders/gone-explicit.png',
      target: 'renders/gone-explicit.png',
      kind: 'image',
      explicit: true,
    })
    rmSync(join(shareWs, 'renders', 'gone-explicit.png'))
    expect(board.refreshStageReleaseState()).toBe(true)
    expect(board.stageSnapshot().artifacts.map((a) => a.id)).toEqual([kept.artifact.id])
    expect(
      board.stageSnapshot().artifacts.find((a) => a.id === goneExplicit.artifact.id),
    ).toBeUndefined()
    const vAfterRefresh = board.stageSnapshot().stageVersion ?? 0
    expect(vAfterRefresh).toBe(3)
    board.close()

    rmSync(join(shareWs, 'renders', 'kept.png'))
    const reloaded = new Board({ dir, swarmId: 'share-prune', workspaceRoot: ws })
    expect(reloaded.stageSnapshot().artifacts).toEqual([])
    expect(reloaded.stageSnapshot().stageVersion).toBe(vAfterRefresh + 1)
    reloaded.close()

    const corruptDir = makeTempDir()
    writeFileSync(
      join(corruptDir, 'stage.json'),
      JSON.stringify({ version: 1, stageVersion: 12, artifacts: [{ invalid: true }] }),
      'utf8',
    )
    const corruptBoard = new Board({ dir: corruptDir, swarmId: 'corrupt-stage', workspaceRoot: ws })
    expect(corruptBoard.stageSnapshot().stageVersion).toBe(12)
    expect(corruptBoard.stageSnapshot().artifacts).toEqual([])
    corruptBoard.close()
  })

  it('looks up persisted swarm members read-only by session id and normalizes dirty finished projections without mutating disk', () => {
    const missingDir = join(makeTempDir(), 'no-board-here')
    expect(inspectPersistedSwarmMemberBySession(missingDir, 'sess-1')).toBeNull()
    expect(existsSync(missingDir)).toBe(false)

    const dir = makeTempDir()
    const ws = makeTempDir()
    const membersJson = JSON.stringify({
      title: 'Dirty Finished Board',
      members: {
        coordinator: {
          conversation_id: 'root-sess',
          model: 'm1',
          role: 'coordinator',
          wake_mode: 'mentions',
          wait_since: 2,
          last_read_seq: 2,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: null,
          channels: [],
          desired_state: '',
          desired_model: 'm1',
          applied_model: 'm1',
          phase: 'done',
        },
        'worker-a': {
          conversation_id: 'wa-conv',
          model: 'm1',
          role: 'worker',
          wake_mode: 'working',
          wait_since: 0,
          last_read_seq: 1,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: 'coordinator',
          channels: [],
          desired_state: '',
          desired_model: 'm1',
          applied_model: 'm1',
          phase: 'running',
        },
        'worker-b': {
          conversation_id: 'wb-conv',
          model: 'm1',
          role: 'worker',
          wake_mode: 'mentions',
          wait_since: 2,
          last_read_seq: 2,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: 'coordinator',
          channels: [],
          desired_state: '',
          desired_model: 'm1',
          applied_model: 'm1',
          phase: 'waiting',
        },
        monitor: {
          conversation_id: 'mon-conv',
          model: 'm1',
          role: 'monitor',
          wake_mode: 'working',
          wait_since: 0,
          last_read_seq: 1,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: 'coordinator',
          channels: [],
          desired_state: '',
          desired_model: 'm1',
          applied_model: 'm1',
          phase: 'running',
        },
        narrator: {
          conversation_id: 'nar-conv',
          model: 'm1',
          role: 'narrator',
          wake_mode: 'anything',
          wait_since: 2,
          last_read_seq: 2,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: false,
          added_by: 'coordinator',
          channels: [],
          desired_state: '',
          desired_model: 'm1',
          applied_model: 'm1',
          phase: 'waiting',
        },
        'killed-w': {
          conversation_id: 'kw-conv',
          model: 'm1',
          role: 'worker',
          wake_mode: 'mentions',
          wait_since: 0,
          last_read_seq: 0,
          last_nudged_seq: 0,
          last_park_blocked_seq: 0,
          killed: true,
          added_by: 'coordinator',
          channels: [],
          desired_state: '',
          desired_model: 'm1',
          applied_model: 'm1',
          phase: 'killed',
        },
      },
    })
    const runtimeJson = JSON.stringify({
      swarm_id: 'dirty-finished',
      workspace_root: ws,
      created_at: '2026-12-20T00:00:00.000Z',
      finished: true,
      members: {
        coordinator: {
          status: 'waiting',
          paused: false,
          finished: true,
          fork_of: null,
          workspace: { kind: 'inherit', path: ws, owned: false },
          boardToolsUnlocked: true,
          step_count: 0,
          created_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
          dsh_session_id: 'root-sess',
        },
        'worker-a': {
          status: 'working',
          paused: true,
          finished: false,
          fork_of: null,
          workspace: { kind: 'inherit', path: ws, owned: false },
          boardToolsUnlocked: true,
          manual_pause: {
            id: 'pause-1',
            session: 'root-sess',
            turn: 1,
            state: 'paused',
            brief: 'hold worker-a',
          },
          step_count: 0,
          created_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
          dsh_session_id: 'wa-dsh',
        },
        'worker-b': {
          status: 'waiting',
          paused: false,
          finished: false,
          fork_of: null,
          workspace: { kind: 'inherit', path: ws, owned: false },
          boardToolsUnlocked: true,
          step_count: 0,
          created_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
          dsh_session_id: 'wb-dsh',
        },
        monitor: {
          status: 'working',
          paused: false,
          finished: false,
          fork_of: null,
          workspace: { kind: 'inherit', path: ws, owned: false },
          boardToolsUnlocked: true,
          step_count: 0,
          created_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
          dsh_session_id: 'mon-dsh',
        },
        narrator: {
          status: 'waiting',
          paused: false,
          finished: false,
          fork_of: null,
          workspace: { kind: 'inherit', path: ws, owned: false },
          boardToolsUnlocked: true,
          step_count: 0,
          created_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
          dsh_session_id: 'nar-dsh',
        },
        'killed-w': {
          status: 'stopped',
          paused: false,
          finished: false,
          fork_of: null,
          workspace: { kind: 'inherit', path: ws, owned: false },
          boardToolsUnlocked: true,
          step_count: 0,
          created_at: '2026-12-20T00:00:00.000Z',
          updated_at: '2026-12-20T00:00:00.000Z',
          dsh_session_id: 'kw-dsh',
        },
      },
    })
    const boardJsonl =
      JSON.stringify({
        seq: 1,
        time: '00:00:00',
        agent: 'coordinator',
        text: '@worker-a do work',
      }) +
      '\n' +
      JSON.stringify({
        seq: 2,
        time: '00:01:00',
        agent: 'coordinator',
        text: '[done] complete',
      }) +
      '\n'
    writeFileSync(join(dir, 'members.json'), membersJson, 'utf8')
    writeFileSync(join(dir, 'runtime.json'), runtimeJson, 'utf8')
    writeFileSync(join(dir, 'board.jsonl'), boardJsonl, 'utf8')

    expect(inspectPersistedSwarmMemberBySession(dir, '')).toBeNull()
    expect(inspectPersistedSwarmMemberBySession(dir, 'unknown-sess')).toBeNull()
    expect(inspectPersistedSwarmMemberBySession(dir, 'wa-dsh')).toEqual({
      name: 'worker-a',
      role: 'worker',
      killed: false,
      retired: false,
      finished: true,
      wakeableAfterFinish: false,
    })
    expect(inspectPersistedSwarmMemberBySession(dir, 'wb-conv')).toEqual({
      name: 'worker-b',
      role: 'worker',
      killed: false,
      retired: false,
      finished: true,
      wakeableAfterFinish: false,
    })
    expect(inspectPersistedSwarmMemberBySession(dir, 'mon-dsh')).toEqual({
      name: 'monitor',
      role: 'monitor',
      killed: false,
      retired: false,
      finished: true,
      wakeableAfterFinish: false,
    })
    expect(inspectPersistedSwarmMemberBySession(dir, 'nar-dsh')).toEqual({
      name: 'narrator',
      role: 'narrator',
      killed: false,
      retired: false,
      finished: true,
      wakeableAfterFinish: true,
    })
    expect(inspectPersistedSwarmMemberBySession(dir, 'kw-dsh')).toEqual({
      name: 'killed-w',
      role: 'worker',
      killed: true,
      retired: false,
      finished: true,
      wakeableAfterFinish: false,
    })

    const board = new Board({ dir, swarmId: 'dirty-finished', readOnly: true })
    const status = board.status()
    const proj = board.projectionSummary()
    const snap = board.snapshot()
    const graph = board.graph()

    expect(status.counts.working).toBe(0)
    expect(proj.counts.working).toBe(0)
    expect(snap.counts.working).toBe(0)

    for (const collection of [status.members, proj.members, snap.members]) {
      for (const name of ['worker-a', 'worker-b', 'monitor']) {
        const m = collection.find((entry) => entry.name === name)!
        expect(m.state).toBe('stopped')
        expect(m.status).toBe('stopped')
        expect(m.paused).toBe(false)
        expect(m.pauseState).toBeUndefined()
        expect(m.parked_on).not.toContain('working')
      }
      expect(collection.find((entry) => entry.name === 'coordinator')?.state).toBe('waiting')
      expect(collection.find((entry) => entry.name === 'coordinator')?.finished).toBe(true)
      expect(collection.find((entry) => entry.name === 'narrator')?.state).toBe('waiting')
    }
    expect(proj.members.find((entry) => entry.name === 'killed-w')?.killed).toBe(true)
    expect(graph.nodes.find((n) => n.id === 'worker-a')?.state).toBe('stopped')
    expect(graph.nodes.find((n) => n.id === 'worker-b')?.state).toBe('stopped')
    expect(graph.nodes.find((n) => n.id === 'coordinator')?.state).toBe('waiting')

    expect(readFileSync(join(dir, 'members.json'), 'utf8')).toBe(membersJson)
    expect(readFileSync(join(dir, 'runtime.json'), 'utf8')).toBe(runtimeJson)
    expect(readFileSync(join(dir, 'board.jsonl'), 'utf8')).toBe(boardJsonl)
    board.close()

    const malformedDir = makeTempDir()
    writeFileSync(join(malformedDir, 'members.json'), 'null', 'utf8')
    writeFileSync(join(malformedDir, 'runtime.json'), '[]', 'utf8')
    expect(() => inspectPersistedSwarmMemberBySession(malformedDir, 'any-sess')).toThrow()

    const mixedDir = makeTempDir()
    writeFileSync(
      join(mixedDir, 'members.json'),
      JSON.stringify({
        members: {
          'Worker-Mix': { role: 'worker', killed: false, conversation_id: 'mix-conv' },
        },
      }),
      'utf8',
    )
    writeFileSync(
      join(mixedDir, 'runtime.json'),
      JSON.stringify({
        finished: true,
        members: { 'worker-mix': { dsh_session_id: 'mix-dsh' } },
      }),
      'utf8',
    )
    expect(inspectPersistedSwarmMemberBySession(mixedDir, 'mix-dsh')).toEqual({
      name: 'worker-mix',
      role: 'worker',
      killed: false,
      retired: false,
      finished: true,
      wakeableAfterFinish: false,
    })

    const stoppedDirtyDir = makeTempDir()
    writeFileSync(
      join(stoppedDirtyDir, 'members.json'),
      JSON.stringify({
        title: 'Dirty Stopped',
        members: {
          worker: {
            conversation_id: 'ws-conv',
            model: 'm1',
            role: 'worker',
            wake_mode: 'working',
            wait_since: 5,
            last_read_seq: 1,
            last_nudged_seq: 0,
            last_park_blocked_seq: 0,
            killed: false,
            added_by: 'coordinator',
            channels: [],
            desired_state: '',
            desired_model: 'm1',
            applied_model: 'm1',
            phase: 'stopped',
          },
        },
      }),
      'utf8',
    )
    writeFileSync(
      join(stoppedDirtyDir, 'runtime.json'),
      JSON.stringify({
        swarm_id: 'dirty-stopped',
        workspace_root: ws,
        created_at: '2026-12-20T00:00:00.000Z',
        finished: true,
        members: {
          worker: {
            status: 'stopped',
            paused: true,
            finished: false,
            fork_of: null,
            workspace: { kind: 'inherit', path: ws, owned: false },
            boardToolsUnlocked: true,
            manual_pause: {
              id: 'p-dirty',
              session: 'root',
              turn: 1,
              state: 'paused',
              brief: 'stale',
            },
            step_count: 0,
            created_at: '2026-12-20T00:00:00.000Z',
            updated_at: '2026-12-20T00:00:00.000Z',
          },
        },
      }),
      'utf8',
    )
    const dirtyStoppedBoard = new Board({
      dir: stoppedDirtyDir,
      swarmId: 'dirty-stopped',
      readOnly: true,
    })
    const dirtyWorker = dirtyStoppedBoard.status().members.find((m) => m.name === 'worker')!
    expect(dirtyWorker.state).toBe('stopped')
    expect(dirtyWorker.paused).toBe(false)
    expect(dirtyWorker.pauseState).toBeUndefined()
    expect(dirtyWorker.parked_on).not.toContain('manual')
    dirtyStoppedBoard.close()
  })

  it('persists markRead and markSeen once with a single onChange broadcast during board.read', async () => {
    const dir = makeTempDir()
    const renameTargets: string[] = []
    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof nodeFs>()
      return {
        ...actual,
        renameSync: (
          fromPath: Parameters<typeof actual.renameSync>[0],
          toPath: Parameters<typeof actual.renameSync>[1],
        ) => {
          renameTargets.push(String(toPath))
          return actual.renameSync(fromPath, toPath)
        },
      }
    })
    try {
      const { Board: IsolatedBoard } = await import('@host/board')
      const board = new IsolatedBoard({ dir, swarmId: 'read-once', workspaceRoot: dir })
      board.addMember({ name: 'coordinator', role: 'coordinator', conversation_id: 'c0' })
      board.addMember({ name: 'alpha', role: 'worker', conversation_id: 'c1' })
      const p1 = await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha first' })
      const p2 = await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha second' })
      let changeCount = 0
      const unsub = board.onChange(() => {
        changeCount += 1
      })

      renameTargets.length = 0
      const page = board.read('alpha', { since: 0 })
      expect(page.messages.map((m) => m.seq)).toEqual([p1.seq, p2.seq])
      expect(changeCount).toBe(1)
      expect(renameTargets).toEqual([board.membersFile])
      const persistedMembers = JSON.parse(readFileSync(board.membersFile, 'utf8')) as {
        members: Record<string, { last_read_seq: number; last_nudged_seq: number }>
      }
      expect(persistedMembers.members['alpha']?.last_read_seq).toBe(p2.seq)
      expect(persistedMembers.members['alpha']?.last_nudged_seq).toBe(p2.seq)

      changeCount = 0
      renameTargets.length = 0
      board.read('alpha', { since: 0 })
      expect(changeCount).toBe(0)
      expect(renameTargets).toEqual([])

      const p3 = await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha third' })
      board.updateMemberMetadata('alpha', { notified_seqs: [p3.seq] })
      changeCount = 0
      renameTargets.length = 0
      board.read('alpha', { since: p2.seq })
      expect(changeCount).toBe(1)
      expect(renameTargets).toEqual([board.membersFile, board.runtimeFile])
      const persistedRuntime = JSON.parse(readFileSync(board.runtimeFile, 'utf8')) as {
        members: Record<string, { notified_seqs?: number[] }>
      }
      expect(persistedRuntime.members['alpha']?.notified_seqs).toBeUndefined()

      unsub()
      board.close()
    } finally {
      vi.doUnmock('node:fs')
      vi.resetModules()
    }
  })
})
