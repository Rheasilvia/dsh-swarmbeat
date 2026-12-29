import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-t02-'))
  tempDirs.push(dir)
  return dir
}

function createFixture(dir: string): Board {
  const board = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: 'c0',
    status: 'waiting',
  })
  board.addMember({ name: 'alpha', role: 'worker', conversation_id: 'c1', status: 'waiting' })
  return board
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 02 torn message log recovery', () => {
  it('keeps intact posts after an unterminated torn line visible across two restarts without losing seqs', async () => {
    const dir = makeTempDir()
    const first = createFixture(dir)
    const p1 = await first.append({ agent: 'coordinator', to: [], text: 'one' })
    expect(p1.seq).toBe(1)
    first.close()

    const tornFragment = '{"seq":2,"broken":'
    appendFileSync(join(dir, 'board.jsonl'), tornFragment, 'utf8')

    const rawBeforeAppend = readFileSync(join(dir, 'board.jsonl'))
    const readOnly = new Board({ dir, swarmId: 'torn', workspaceRoot: dir, readOnly: true })
    readOnly.close()
    expect(readFileSync(join(dir, 'board.jsonl')).equals(rawBeforeAppend)).toBe(true)

    const second = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    expect(second.head).toBe(1)
    expect(second.posts()).toHaveLength(1)
    const p2 = await second.append({ agent: 'coordinator', to: [], text: 'two' })
    const p3 = await second.append({ agent: 'coordinator', to: [], text: 'three' })
    expect(p2.seq).toBeGreaterThan(1)
    expect(p3.seq).toBeGreaterThan(p2.seq)
    second.close()

    const third = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    const visible = third.posts().map((p) => p.seq)
    expect(visible).toEqual([p1.seq, p2.seq, p3.seq])
    const p4 = await third.append({ agent: 'coordinator', to: [], text: 'four' })
    expect(p4.seq).toBeGreaterThan(p3.seq)
    third.close()

    expect(readFileSync(join(dir, 'board.jsonl'), 'utf8')).toContain(tornFragment)
  })

  it.each([
    ['missing', undefined],
    ['invalid selector', { selectors: ['alpha'], targets: [] }],
    [
      'empty selectors with target',
      { selectors: [], targets: [{ member: 'alpha', authority: 'notify' }] },
    ],
    [
      'unrelated direct target',
      { selectors: ['@beta'], targets: [{ member: 'alpha', authority: 'notify' }] },
    ],
    [
      'channel target without channel',
      {
        selectors: ['@alpha'],
        targets: [{ member: 'alpha', authority: 'notify', via_channel: true }],
      },
    ],
    [
      'channel-only target for an exact recipient',
      {
        selectors: ['@#ops', '@alpha'],
        targets: [{ member: 'alpha', authority: 'notify', via_channel: true }],
      },
    ],
    [
      'unrelated group target',
      { selectors: ['group:alpha'], targets: [{ member: 'alpha', authority: 'notify' }] },
    ],
    [
      'broadcast recovery grant',
      { selectors: ['@all'], targets: [{ member: 'alpha', authority: 'coordinator' }] },
    ],
    [
      'missing review version',
      { selectors: ['@alpha'], targets: [{ member: 'alpha', authority: 'review' }] },
    ],
    [
      'duplicate target',
      { selectors: ['@alpha'], targets: Array(2).fill({ member: 'alpha', authority: 'notify' }) },
    ],
  ] as const)(
    'rejects %s in a new post route without reparsing its text or rewriting the log',
    async (_, route) => {
      const dir = makeTempDir()
      const first = createFixture(dir)
      await first.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha recovered?' })
      first.close()
      const path = join(dir, 'board.jsonl')
      const post = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
      const damaged = JSON.stringify({ ...post, route }) + '\n'
      writeFileSync(path, damaged)
      for (const readOnly of [true, false]) {
        expect(() =>
          new Board({ dir, swarmId: 'torn', workspaceRoot: dir, readOnly }).close(),
        ).toThrow(/route/i)
        expect(readFileSync(path, 'utf8')).toBe(damaged)
      }
    },
  )

  it('handles complete final line without newline, CRLF, blank lines, truncated UTF-8, mid-file corruption, and duplicate/decreasing seqs', async () => {
    const dir = makeTempDir()
    const init = createFixture(dir)
    init.close()

    const now = new Date().toISOString()
    const route = { selectors: [], targets: [] }
    const lines = [
      JSON.stringify({ seq: 1, agent: 'coordinator', text: 'first', time: now, route }),
      '',
      'not-json-at-all',
      '{"seq":999,"wrong":true}',
      JSON.stringify({ seq: 1, agent: 'coordinator', text: 'dup-seq', time: now, route }),
      JSON.stringify({ seq: 3, agent: 'coordinator', text: 'third', time: now, route }),
      JSON.stringify({ seq: 2, agent: 'coordinator', text: 'decreasing', time: now, route }),
      JSON.stringify({ seq: 4, agent: 'coordinator', text: 'fourth-no-nl', time: now, route }),
    ]
    const validBuf = Buffer.from(lines.join('\r\n'), 'utf8')
    writeFileSync(join(dir, 'board.jsonl'), validBuf)

    const loaded = new Board({ dir, swarmId: 'torn', workspaceRoot: dir, readOnly: true })
    expect(loaded.posts().map((p) => [p.seq, p.text])).toEqual([
      [1, 'first'],
      [3, 'third'],
      [4, 'fourth-no-nl'],
    ])
    expect(loaded.head).toBe(4)
    expect(loaded.logDiagnostics.incompleteHistory).toBe(true)
    expect(loaded.logDiagnostics.corruptSegments.length).toBeGreaterThanOrEqual(4)
    loaded.close()

    const utf8Dir = makeTempDir()
    const uInit = createFixture(utf8Dir)
    await uInit.append({ agent: 'coordinator', to: [], text: 'alpha' })
    uInit.close()
    const badUtf8 = Buffer.from([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xe4, 0xb8])
    appendFileSync(join(utf8Dir, 'board.jsonl'), badUtf8)
    const uSecond = new Board({ dir: utf8Dir, swarmId: 'torn', workspaceRoot: utf8Dir })
    const afterUtf8 = await uSecond.append({ agent: 'coordinator', to: [], text: 'survived-utf8' })
    expect(afterUtf8.seq).toBe(2)
    uSecond.close()
    const uThird = new Board({
      dir: utf8Dir,
      swarmId: 'torn',
      workspaceRoot: utf8Dir,
      readOnly: true,
    })
    expect(uThird.posts().map((p) => p.text)).toEqual(['alpha', 'survived-utf8'])
    uThird.close()
  })

  it('preserves ordered channel control record after torn tail and flags uncertain channel history on mid-log corruption', async () => {
    const dir = makeTempDir()
    const first = createFixture(dir)
    await first.createChannel({ name: 'backend', by: 'coordinator', topic: 'API' })
    await first.append({ agent: 'coordinator', to: [], text: 'hi' })
    first.close()

    appendFileSync(join(dir, 'board.jsonl'), '{"seq":3,"bad', 'utf8')
    const second = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    await second.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })
    expect(second.logDiagnostics.incompleteHistory).toBe(true)
    expect(second.logDiagnostics.channelHistoryUncertain).toBe(true)
    second.close()
  })

  it('caps read cursor before unexplained deleted committed lines and blocks non-main writes on corrupt archive records', async () => {
    const dir = makeTempDir()
    const first = createFixture(dir)
    await first.createChannel({ name: 'backend', by: 'coordinator', topic: 'API' })
    await first.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })
    const pGap = await first.append({
      agent: 'coordinator',
      to: ['@alpha'],
      text: '@alpha important gap',
    })
    await first.archiveChannel({ name: 'backend', by: 'coordinator' })
    const archiveSeq = first.head
    await first.append({ agent: 'coordinator', to: [], text: 'after archive' })
    first.close()

    const boardPath = join(dir, 'board.jsonl')
    const lines = readFileSync(boardPath, 'utf8').split('\n')
    const tampered = lines
      .filter((line) => !line || (JSON.parse(line) as { seq: number }).seq !== pGap.seq)
      .map((line) =>
        line && (JSON.parse(line) as { seq: number }).seq === archiveSeq ? '{"control":' : line,
      )
    writeFileSync(boardPath, tampered.join('\n'), 'utf8')

    const reopened = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    try {
      expect(reopened.logDiagnostics.incompleteHistory).toBe(true)
      expect(reopened.logDiagnostics.channelHistoryUncertain).toBe(true)
      expect(reopened.logDiagnostics.missingSeqs).toContain(pGap.seq)
      reopened.read('alpha', { since: 0 })
      expect(reopened.member('alpha')!.last_read_seq).toBeLessThan(pGap.seq)
      await expect(
        reopened.append({ agent: 'coordinator', channel: 'backend', to: [], text: 'blocked' }),
      ).rejects.toThrow(/uncertain|channel/i)
      await expect(
        reopened.createChannel({ name: 'ops', by: 'coordinator', topic: 'blocked' }),
      ).rejects.toThrow(/uncertain|channel/i)
      await expect(
        reopened.append({
          agent: 'coordinator',
          channel: 'main',
          to: ['@#backend'],
          text: '@#backend route test',
        }),
      ).rejects.toThrow(/uncertain|channel/i)
      const direct = await reopened.append({
        agent: 'coordinator',
        channel: 'main',
        to: ['@alpha'],
        text: '@alpha direct ok',
      })
      expect(direct.seq).toBeGreaterThan(0)
    } finally {
      reopened.close()
    }
  })

  it('detects deleted confirmed tail archive records across restarts without confusing them with unused reservations (B17)', async () => {
    const dir = makeTempDir()
    const first = createFixture(dir)
    await first.createChannel({ name: 'backend', by: 'coordinator', topic: 'API' })
    await first.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })
    await first.archiveChannel({ name: 'backend', by: 'coordinator' })
    const lost = first.head
    first.close()

    const boardPath = join(dir, 'board.jsonl')
    const lines = readFileSync(boardPath, 'utf8').split('\n')
    writeFileSync(
      boardPath,
      lines
        .filter((line) => !line || (JSON.parse(line) as { seq: number }).seq !== lost)
        .join('\n'),
      'utf8',
    )

    const reopened = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    try {
      expect(reopened.logDiagnostics.incompleteHistory).toBe(true)
      expect(reopened.logDiagnostics.channelHistoryUncertain).toBe(true)
      expect(reopened.logDiagnostics.missingSeqs).toContain(lost)
      await expect(
        reopened.append({
          agent: 'coordinator',
          channel: 'backend',
          to: ['@alpha'],
          text: '@alpha blocked',
        }),
      ).rejects.toThrow(/uncertain|channel/i)
    } finally {
      reopened.close()
    }

    const again = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    try {
      expect(again.logDiagnostics.incompleteHistory).toBe(true)
      expect(again.logDiagnostics.missingSeqs).toContain(lost)
    } finally {
      again.close()
    }
  })

  it('blocks channel routing when a legacy seq-floor file loses a tail archive record (C08) while preserving healthy main-only reservations (C11)', async () => {
    const dir = makeTempDir()
    const first = createFixture(dir)
    await first.createChannel({ name: 'backend', by: 'coordinator', topic: 'API' })
    await first.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })
    await first.archiveChannel({ name: 'backend', by: 'coordinator' })
    const lost = first.head
    first.close()

    const boardPath = join(dir, 'board.jsonl')
    const lines = readFileSync(boardPath, 'utf8').split('\n')
    writeFileSync(
      boardPath,
      lines
        .filter((line) => !line || (JSON.parse(line) as { seq: number }).seq !== lost)
        .join('\n'),
      'utf8',
    )
    writeFileSync(join(dir, 'seq-floor.json'), JSON.stringify({ floor: lost }), 'utf8')

    const reopened = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    try {
      expect(reopened.logDiagnostics.incompleteHistory).toBe(true)
      expect(reopened.logDiagnostics.channelHistoryUncertain).toBe(true)
      expect(reopened.logDiagnostics.missingSeqs).toContain(lost)
      await expect(
        reopened.append({
          agent: 'coordinator',
          channel: 'backend',
          to: ['@alpha'],
          text: '@alpha blocked',
        }),
      ).rejects.toThrow(/uncertain|channel/i)
      await expect(
        reopened.append({
          agent: 'coordinator',
          channel: 'main',
          to: ['@#backend'],
          text: '@#backend blocked',
        }),
      ).rejects.toThrow(/uncertain|channel/i)
      const direct = await reopened.append({
        agent: 'coordinator',
        channel: 'main',
        to: ['@alpha'],
        text: '@alpha direct ok',
      })
      expect(direct.seq).toBeGreaterThan(lost)
    } finally {
      reopened.close()
    }

    const healthyDir = makeTempDir()
    const mainOnly = createFixture(healthyDir)
    const p1 = await mainOnly.append({ agent: 'coordinator', to: [], text: 'first' })
    const p2 = await mainOnly.append({ agent: 'coordinator', to: [], text: 'second' })
    const unusedReservation = p2.seq + 1
    mainOnly.close()

    writeFileSync(
      join(healthyDir, 'seq-floor.json'),
      JSON.stringify({ floor: unusedReservation }),
      'utf8',
    )

    const reopenedHealthy = new Board({
      dir: healthyDir,
      swarmId: 'torn',
      workspaceRoot: healthyDir,
    })
    try {
      expect(p1.seq).toBe(1)
      expect(reopenedHealthy.logDiagnostics.incompleteHistory).toBe(false)
      expect(reopenedHealthy.logDiagnostics.channelHistoryUncertain).toBe(false)
      const next = await reopenedHealthy.append({ agent: 'coordinator', to: [], text: 'after gap' })
      expect(next.seq).toBe(unusedReservation + 1)
    } finally {
      reopenedHealthy.close()
    }
  })

  it('blocks subscribe, unsubscribe, archive, and createChannel when legacy channel history is uncertain (D04)', async () => {
    const dir = makeTempDir()
    const first = createFixture(dir)
    await first.createChannel({ name: 'backend', by: 'coordinator', topic: 'API' })
    await first.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' })
    await first.archiveChannel({ name: 'backend', by: 'coordinator' })
    const lost = first.head
    first.close()

    const boardPath = join(dir, 'board.jsonl')
    const lines = readFileSync(boardPath, 'utf8').split('\n')
    writeFileSync(
      boardPath,
      lines
        .filter((line) => !line || (JSON.parse(line) as { seq: number }).seq !== lost)
        .join('\n'),
      'utf8',
    )
    writeFileSync(join(dir, 'seq-floor.json'), JSON.stringify({ floor: lost }), 'utf8')

    const reopened = new Board({ dir, swarmId: 'torn', workspaceRoot: dir })
    try {
      expect(reopened.logDiagnostics.channelHistoryUncertain).toBe(true)
      await expect(
        reopened.subscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' }),
      ).rejects.toThrow(/uncertain|channel/i)
      await expect(
        reopened.unsubscribe({ name: 'alpha', channel: 'backend', by: 'coordinator' }),
      ).rejects.toThrow(/uncertain|channel/i)
      await expect(reopened.archiveChannel({ name: 'backend', by: 'coordinator' })).rejects.toThrow(
        /uncertain|channel/i,
      )
      await expect(
        reopened.createChannel({ name: 'ops', by: 'coordinator', topic: 'blocked' }),
      ).rejects.toThrow(/uncertain|channel/i)
      const direct = await reopened.append({
        agent: 'coordinator',
        channel: 'main',
        to: ['@alpha'],
        text: '@alpha direct post ok',
      })
      expect(direct.seq).toBeGreaterThan(lost)
    } finally {
      reopened.close()
    }
  })

  it('keeps legitimate legacy main-only reservations healthy after creating a new channel and remounting (D05)', async () => {
    const dirA = makeTempDir()
    const firstA = createFixture(dirA)
    await firstA.append({ agent: 'coordinator', to: [], text: 'p1' })
    await firstA.append({ agent: 'coordinator', to: [], text: 'p2' })
    await firstA.append({ agent: 'coordinator', to: [], text: 'p3' })
    const reserved = firstA.head + 1
    firstA.close()
    writeFileSync(join(dirA, 'seq-floor.json'), JSON.stringify({ floor: reserved }), 'utf8')

    const secondA = new Board({ dir: dirA, swarmId: 'torn', workspaceRoot: dirA })
    try {
      const p5 = await secondA.append({ agent: 'coordinator', to: [], text: 'after reservation' })
      expect(p5.seq).toBe(reserved + 1)
      await secondA.createChannel({ name: 'fresh', by: 'coordinator', topic: 'New channel' })
      expect(secondA.logDiagnostics.channelHistoryUncertain).toBe(false)
      expect(secondA.logDiagnostics.missingSeqs).toEqual([])
      const p7 = await secondA.append({
        agent: 'coordinator',
        channel: 'fresh',
        to: [],
        text: 'in fresh',
      })
      expect(p7.seq).toBeGreaterThan(p5.seq)
    } finally {
      secondA.close()
    }

    const thirdA = new Board({ dir: dirA, swarmId: 'torn', workspaceRoot: dirA })
    try {
      expect(thirdA.logDiagnostics.channelHistoryUncertain).toBe(false)
      expect(thirdA.logDiagnostics.missingSeqs).toEqual([])
      const p8 = await thirdA.append({
        agent: 'coordinator',
        channel: 'fresh',
        to: [],
        text: 'remount ok',
      })
      expect(p8.seq).toBeGreaterThan(0)
    } finally {
      thirdA.close()
    }

    const dirB = makeTempDir()
    const firstB = createFixture(dirB)
    await firstB.append({ agent: 'coordinator', to: [], text: 'm1' })
    const reservedB = firstB.head + 1
    firstB.close()
    writeFileSync(join(dirB, 'seq-floor.json'), JSON.stringify({ floor: reservedB }), 'utf8')

    const secondB = new Board({ dir: dirB, swarmId: 'torn', workspaceRoot: dirB })
    try {
      await secondB.createChannel({ name: 'fresh', by: 'coordinator', topic: 'First write' })
      expect(secondB.logDiagnostics.channelHistoryUncertain).toBe(false)
      expect(secondB.logDiagnostics.missingSeqs).toEqual([])
      const postB = await secondB.append({
        agent: 'coordinator',
        channel: 'fresh',
        to: [],
        text: 'channel first ok',
      })
      expect(postB.seq).toBeGreaterThan(reservedB)
    } finally {
      secondB.close()
    }
  })
})
