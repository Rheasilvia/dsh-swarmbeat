import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Board } from '@host/board'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'swarmbeat-t03-'))
  tempDirs.push(dir)
  return dir
}

function seedFixture(dir: string): Board {
  const board = new Board({ dir, swarmId: 'lock-test', workspaceRoot: dir })
  board.addMember({
    name: 'coordinator',
    role: 'coordinator',
    conversation_id: 'c0',
    status: 'waiting',
  })
  return board
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Ticket 03 single writer ownership and monotonic seq floor', () => {
  it('rejects a second writable Board on the same dir or symlink alias while allowing concurrent readOnly readers', async () => {
    const dir = makeTempDir()
    const alias = join(makeTempDir(), 'board-alias')
    symlinkSync(dir, alias)

    const writer = seedFixture(dir)
    const p1 = await writer.append({ agent: 'coordinator', to: [], text: 'first' })
    expect(p1.seq).toBe(1)

    expect(() => new Board({ dir, swarmId: 'lock-test', workspaceRoot: dir })).toThrow(/locked/i)
    expect(() => new Board({ dir: alias, swarmId: 'lock-test', workspaceRoot: dir })).toThrow(
      /locked/i,
    )

    const reader = new Board({ dir, swarmId: 'lock-test', workspaceRoot: dir, readOnly: true })
    expect(reader.posts().map((p) => p.seq)).toEqual([1])
    reader.close()

    writer.close()
    const reopened = new Board({ dir: alias, swarmId: 'lock-test', workspaceRoot: dir })
    const p2 = await reopened.append({ agent: 'coordinator', to: [], text: 'second' })
    expect(p2.seq).toBe(2)
    reopened.close()
  })

  it('never reuses a reserved seq from seq-floor.json and keeps unused reservations invisible as head', async () => {
    const dir = makeTempDir()
    const board = seedFixture(dir)
    const p1 = await board.append({ agent: 'coordinator', to: [], text: 'committed-1' })
    expect(p1.seq).toBe(1)
    board.close()

    writeFileSync(join(dir, 'seq-floor.json'), JSON.stringify({ floor: 5 }), 'utf8')
    const recovered = new Board({ dir, swarmId: 'lock-test', workspaceRoot: dir })
    expect(recovered.head).toBe(1)
    expect(recovered.reservedFloor).toBe(5)
    const p6 = await recovered.append({ agent: 'coordinator', to: [], text: 'after-floor' })
    expect(p6.seq).toBe(6)
    expect(recovered.head).toBe(6)
    recovered.close()
  })

  it('blocks a live foreign PID lock regardless of age and reclaims a dead PID lock', async () => {
    const dir = makeTempDir()
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'])
    await new Promise<void>((resolve) => child.once('spawn', resolve))
    try {
      const staleOldTime = new Date(Date.now() - 86_400_000).toISOString()
      writeFileSync(
        join(dir, '.writer.lock'),
        JSON.stringify({
          ownerId: 'foreign-live',
          pid: child.pid,
          startedAt: staleOldTime,
        }),
        'utf8',
      )
      expect(() => new Board({ dir, swarmId: 'lock-test', workspaceRoot: dir })).toThrow(/locked/i)
    } finally {
      child.kill('SIGKILL')
      await new Promise<void>((resolve) => child.once('exit', () => resolve()))
    }

    const reclaimed = new Board({ dir, swarmId: 'lock-test', workspaceRoot: dir })
    expect(reclaimed.head).toBe(0)
    reclaimed.close()
  })

  it('does not delete a newer owner lock if a stale owner file was replaced', () => {
    const dir = makeTempDir()
    const board = seedFixture(dir)
    const lockPath = join(dir, '.writer.lock')
    const hijacked = JSON.stringify({
      ownerId: 'new-owner-token',
      pid: process.pid,
      startedAt: new Date().toISOString(),
    })
    writeFileSync(lockPath, hijacked, 'utf8')
    board.close()
    expect(readFileSync(lockPath, 'utf8')).toBe(hijacked)
  })
})
