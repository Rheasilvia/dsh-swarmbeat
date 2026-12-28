import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'

const tempDirs: string[] = []

function makeBoard(): Board {
  const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-t06-'))
  tempDirs.push(dir)
  const board = new Board({ dir, swarmId: 'search', workspaceRoot: dir })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: 'c0',
    status: 'waiting',
  })
  board.addMember({ name: 'alpha', role: 'worker', conversation_id: 'c1', status: 'waiting' })
  board.addMember({ name: 'alpha-2', role: 'worker', conversation_id: 'c2', status: 'waiting' })
  board.addMember({ name: 'beta', role: 'worker', conversation_id: 'c3', status: 'waiting' })
  return board
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 06 bidirectional member search', () => {
  it('filters authored, addressed, and either directions without advancing read cursor or hiding code mentions', async () => {
    const board = makeBoard()
    try {
      await board.append({
        agent: 'coordinator',
        to: ['@alpha'],
        text: '@alpha-2 please check parser',
      })
      await board.append({ agent: 'beta', to: [], text: '@alpha in prose and `@alpha` in code' })
      await board.append({
        agent: 'alpha',
        to: ['@coordinator'],
        text: '@coordinator parser looks good',
      })
      await board.append({ agent: 'coordinator', to: ['@alpha-2'], text: '@alpha separate worker' })

      const byText = board.read('coordinator', { query: 'in prose' })
      expect(byText.messages.map((m) => m.seq)).toEqual([2])
      const authored = board.read('coordinator', { member: 'alpha', direction: 'authored' })
      expect(authored.messages.map((m) => m.seq)).toEqual([3])

      const addressed = board.read('coordinator', { member: 'alpha', direction: 'addressed' })
      expect(addressed.messages.map((m) => m.seq)).toEqual([1])

      const either = board.read('coordinator', { member: 'alpha', direction: 'either' })
      expect(either.messages.map((m) => m.seq)).toEqual([1, 3])

      const alphaBefore = board.member('alpha')?.last_read_seq
      const filteredAsAlpha = board.read('alpha', {
        since: 0,
        member: 'coordinator',
        direction: 'authored',
      })
      expect(filteredAsAlpha.messages.map((m) => m.seq)).toEqual([1, 4])
      expect(board.member('alpha')?.last_read_seq).toBe(alphaBefore)
    } finally {
      board.close()
    }
  })

  it('rejects direction without member and paginates matching results across control gaps', async () => {
    const board = makeBoard()
    try {
      expect(() => board.read('coordinator', { direction: 'addressed' })).toThrow(/member/i)
      await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha first' })
      await board.createChannel({ name: 'ops', topic: 'ops', by: 'coordinator' })
      await board.append({ agent: 'beta', to: [], text: 'noise' })
      await board.append({ agent: 'coordinator', to: ['@alpha'], text: '@alpha second' })

      const page1 = board.read('coordinator', {
        since: 0,
        limit: 1,
        member: 'alpha',
        direction: 'addressed',
      })
      expect(page1.messages.map((m) => m.seq)).toEqual([1])
      expect(page1.next_since).toBeGreaterThanOrEqual(1)

      const page2 = board.read('coordinator', {
        since: page1.next_since ?? page1.tail_from_seq,
        limit: 1,
        member: 'alpha',
        direction: 'addressed',
      })
      expect(page2.messages.map((m) => m.seq)).toEqual([4])
    } finally {
      board.close()
    }
  })

  it('excludes late joiners from historical @all broadcasts via recorded addressed_members', async () => {
    const board = makeBoard()
    try {
      const posted = await board.append({
        agent: 'coordinator',
        to: ['@all'],
        text: '@all original broadcast',
      })
      expect(posted.message.addressed_members).toContain('alpha')
      board.addMember({ name: 'late', role: 'worker', conversation_id: 'c4', status: 'waiting' })
      const hostRes = board.read('coordinator', {
        member: 'late',
        direction: 'addressed',
        since: 0,
      })
      expect(hostRes.messages).toEqual([])
      const reloadedMsg = board.read('coordinator', { seqs: [posted.seq], advance: false })
        .messages[0]!
      expect(reloadedMsg.addressed_members).not.toContain('late')
    } finally {
      board.close()
    }
  })
})
