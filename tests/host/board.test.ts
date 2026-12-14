import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SWARM_MAX_POST_BYTES } from '@shared'
import { Board, createBoard } from '@host/board'

const createdDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agy-board-'))
  createdDirs.push(dir)
  return dir
}

async function setupBoard(): Promise<{ readonly board: Board; readonly dir: string }> {
  const dir = makeTempDir()
  const board = await createBoard({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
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

describe('board package', () => {
  it('appends ordered durable records and omits persisted mentions/via_channel on disk', async () => {
    const { board, dir } = await setupBoard()
    const first = await board.append({ agent: 'coordinator', text: '@alpha one' })
    const second = await board.append({ agent: 'alpha', text: 'two' })
    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)
    expect(board.head).toBe(2)

    const lines = readFileSync(join(dir, 'board.jsonl'), 'utf8').trim().split('\n')
    expect(lines).toHaveLength(2)
    const diskRecord = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(diskRecord['seq']).toBe(1)
    expect(diskRecord['agent']).toBe('coordinator')
    expect(diskRecord['text']).toBe('@alpha one')
    expect(diskRecord['mentions']).toBeUndefined()
    expect(diskRecord['via_channel']).toBeUndefined()

    const page = board.read('alpha', { since: 0, advance: false })
    expect(page.messages[0]?.mentions).toEqual(['alpha'])
    board.close()
  })

  it('advances cursor only across returned messages under a byte cap', async () => {
    const { board } = await setupBoard()
    for (let i = 1; i <= 6; i++) {
      await board.append({ agent: 'coordinator', text: `message-${String(i)}-${'x'.repeat(80)}` })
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

  it('rejects placeholders and oversized messages without consuming seq', async () => {
    expect(SWARM_MAX_POST_BYTES).toBe(65536)
    const { board } = await setupBoard()
    await expect(board.append({ agent: 'coordinator', text: '@name take this' })).rejects.toThrow(
      /placeholder mention/,
    )
    expect(board.head).toBe(0)

    await expect(
      board.append({ agent: 'alpha', text: 'x'.repeat(SWARM_MAX_POST_BYTES + 1) }),
    ).rejects.toThrow(/65536/)
    expect(board.head).toBe(0)

    const valid = await board.append({ agent: 'coordinator', text: '@nobody hello' })
    expect(valid.seq).toBe(1)
    expect(valid.warnings).toHaveLength(1)

    await board.append({ agent: 'alpha', text: 'x'.repeat(SWARM_MAX_POST_BYTES) })
    expect(board.head).toBe(2)
    board.close()
  })

  it('validates post preflight with placeholder rejection and additionalRosterNames', async () => {
    const { board } = await setupBoard()
    expect(() => board.validatePost({ agent: 'coordinator', text: '@worker do slice' })).toThrow(
      /placeholder mention/,
    )
    expect(
      board.validatePost({
        agent: 'coordinator',
        text: '@worker do slice',
        additionalRosterNames: ['worker'],
      }),
    ).toEqual({
      body: '@worker do slice',
      channel: 'main',
    })
    board.close()
  })

  it('reconstructs channels from control records without channels.json and preserves history', async () => {
    const { board, dir } = await setupBoard()
    expect(existsSync(join(dir, 'channels.json'))).toBe(false)
    await board.createChannel({ name: 'parser', topic: 'parser work', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'beta', channel: 'parser', by: 'coordinator' })
    await board.unsubscribe({ name: 'beta', channel: 'parser', by: 'coordinator' })
    expect(board.member('beta')?.channels).toEqual([])

    await board.append({ agent: 'alpha', text: 'in parser' })
    expect(board.messages[board.messages.length - 1]).toMatchObject({ channel: 'parser' })

    await board.append({ agent: 'coordinator', text: '@#parser check status' })
    const readAlpha = board.read('alpha', { since: 0, advance: false })
    const channelPost = readAlpha.messages.find((msg) => msg.text.includes('@#parser'))
    expect(channelPost?.channel_mentions).toEqual(['parser'])
    expect(channelPost?.via_channel).toEqual(['alpha'])

    await board.archiveChannel({ name: 'parser', by: 'coordinator' })
    expect(board.homeChannelOf('alpha')).toBe('main')
    await board.append({ agent: 'alpha', text: 'back in main' })
    expect(existsSync(join(dir, 'channels.json'))).toBe(false)

    const visible = board.visibleTo('alpha')
    expect(visible.map((m) => m.text)).toEqual([
      'in parser',
      '@#parser check status',
      'back in main',
    ])

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
    expect(reloaded.listChannels().find((c) => c.name === 'parser')?.archived).toBe(true)
    expect(reloaded.member('alpha')?.channels).toEqual(['parser'])
    expect(reloaded.member('beta')?.channels).toEqual([])
    reloaded.close()
    board.close()
  })

  it('tolerates a torn final JSONL line on reload', async () => {
    const { board, dir } = await setupBoard()
    await board.append({ agent: 'coordinator', text: 'durable line' })
    board.close()

    const boardFile = join(dir, 'board.jsonl')
    writeFileSync(boardFile, `${readFileSync(boardFile, 'utf8')}{"seq":2,"broken":`, 'utf8')

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
    expect(reloaded.head).toBe(1)
    expect(reloaded.posts()).toHaveLength(1)
    reloaded.close()
  })

  it('persists strictly 15 native fields in members.json and omits killed/auxiliary roles from status/graph', async () => {
    const { board, dir } = await setupBoard()
    board.addMember({ name: 'narrator', role: 'narrator', conversation_id: 'cn' })
    board.addMember({ name: 'monitor', role: 'monitor', conversation_id: 'cm' })
    await board.createChannel({ name: 'parser', topic: 'parser', by: 'coordinator' })
    await board.subscribe({ name: 'alpha', channel: 'parser', by: 'coordinator' })
    await board.append({ agent: 'coordinator', text: '@#parser sync' })
    await board.append({ agent: 'alpha', text: '@narrator hidden' })

    let changeEvents = 0
    const unsubChange = board.onChange(() => {
      changeEvents += 1
    })
    board.setPaused('alpha', true)
    expect(board.member('alpha')?.phase).toBe('paused')
    expect(changeEvents).toBe(1)
    unsubChange()

    board.setFinished(true)
    board.updateMemberMetadata('beta', { fork_of: 'coordinator' })
    board.transitionMember('beta', { type: 'kill' })
    expect(board.member('beta')?.phase).toBe('killed')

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
    expect(status.members.find((m) => m.name === 'alpha')?.state).toBe('waiting')

    const projection = board.projectionSummary()
    expect(projection.counts.live).toBe(4)
    expect(projection.counts.killed).toBe(1)
    const killedBeta = projection.members.find((m) => m.name === 'beta')
    expect(killedBeta?.killed).toBe(true)
    expect(killedBeta?.state).toBe('killed')

    const graph = board.graph()
    expect(graph.nodes.some((n) => n.id === 'narrator' || n.id === 'monitor')).toBe(false)
    expect(
      graph.edges.some((e) => e.from === 'coordinator' && e.to === 'alpha' && e.weight === 1),
    ).toBe(true)
    expect(graph.edges.some((e) => e.to === 'narrator' || e.to === 'monitor')).toBe(false)
    board.close()
  })

  it('enforces live worker cap and permanent killed name reservation', async () => {
    const { board } = await setupBoard()
    expect(() => board.validateAdd('alpha')).toThrow(/already has a member/)
    expect(() => board.validateAdd('All')).toThrow(/invalid worker name/)
    expect(() => board.validateAdd('coordinator-1')).toThrow(/invalid worker name/)
    expect(() => board.validateAdd('main')).not.toThrow()
    expect(() => board.validateAdd('here')).not.toThrow()
    expect(() => board.validateAdd('gamma', { maxLiveWorkers: 2 })).toThrow(/live worker/)
    board.transitionMember('beta', { type: 'kill' })
    expect(() => board.validateAdd('beta')).toThrow(/already has a member/)
    expect(() => board.validateAdd('gamma', { maxLiveWorkers: 2 })).not.toThrow()
    board.close()
  })

  it('atomically reads and writes overview view.json', async () => {
    const { board } = await setupBoard()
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
    const { board, dir } = await setupBoard()
    await Promise.all([
      board.append({ agent: 'coordinator', text: 'first post' }),
      board.createChannel({ name: 'backend', topic: 'backend', by: 'coordinator' }),
      board.append({ agent: 'alpha', text: 'second post' }),
    ])
    await board.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })

    expect(board.head).toBe(4)
    expect(board.messages.map((record) => record.seq)).toEqual([1, 2, 3, 4])

    const reloaded = new Board({ dir, swarmId: 'test-swarm', workspaceRoot: dir })
    expect(reloaded.head).toBe(4)
    expect(reloaded.messages.map((record) => record.seq)).toEqual([1, 2, 3, 4])
    reloaded.close()
    board.close()
  })
})
