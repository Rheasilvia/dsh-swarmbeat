import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { canonicalizePath, writeJsonAtomic } from '@host/platform'
import { BoardStorageError } from './diagnostics.ts'
import { ensureDir, nowIso } from './fs-store.ts'

interface LockPayload {
  readonly ownerId: string
  readonly pid: number
  readonly hostname?: string
  readonly startedAt: string
}

const ACTIVE_WRITABLE_OWNERS = new Map<string, BoardWriterLease>()
const LOCAL_HOSTNAME = hostname()

function parseLockPayload(raw: string): LockPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const record = parsed as Record<string, unknown>
    if (
      typeof record['ownerId'] !== 'string' ||
      record['ownerId'].length === 0 ||
      typeof record['pid'] !== 'number' ||
      !Number.isInteger(record['pid']) ||
      record['pid'] <= 0
    ) {
      return null
    }
    return {
      ownerId: record['ownerId'],
      pid: record['pid'],
      ...(typeof record['hostname'] === 'string' ? { hostname: record['hostname'] } : {}),
      startedAt: typeof record['startedAt'] === 'string' ? record['startedAt'] : '',
    }
  } catch {
    return null
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'EPERM'
  }
}

function readExistingLock(
  lockPath: string,
): { readonly raw: string; readonly payload: LockPayload | null } | null {
  try {
    const raw = readFileSync(lockPath, 'utf8')
    return { raw, payload: parseLockPayload(raw) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new BoardStorageError('unreadable_file', 'lock', 'Cannot read board writer lock file.')
  }
}

function writeLockExclusive(lockPath: string, payload: LockPayload): void {
  const fd = openSync(lockPath, 'wx')
  try {
    writeFileSync(fd, JSON.stringify(payload), 'utf8')
  } finally {
    closeSync(fd)
  }
}

export class BoardWriterLease {
  readonly canonicalDir: string
  readonly lockPath: string
  readonly ownerId: string
  private released = false

  private constructor(canonicalDir: string, lockPath: string, ownerId: string) {
    this.canonicalDir = canonicalDir
    this.lockPath = lockPath
    this.ownerId = ownerId
  }

  static acquire(dir: string): BoardWriterLease {
    const canonicalDir = canonicalizePath(dir)
    if (ACTIVE_WRITABLE_OWNERS.has(canonicalDir)) {
      throw new BoardStorageError(
        'board_locked',
        'lock',
        'Board is already locked by an active writable instance in this process.',
      )
    }

    ensureDir(dir)
    const lockPath = join(canonicalDir, '.writer.lock')
    const ownerId = randomUUID()
    const payload: LockPayload = {
      ownerId,
      pid: process.pid,
      hostname: LOCAL_HOSTNAME,
      startedAt: nowIso(),
    }

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        writeLockExclusive(lockPath, payload)
        const lease = new BoardWriterLease(canonicalDir, lockPath, ownerId)
        ACTIVE_WRITABLE_OWNERS.set(canonicalDir, lease)
        return lease
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new BoardStorageError(
            'unreadable_file',
            'lock',
            'Cannot acquire board writer lock file.',
          )
        }
        const existing = readExistingLock(lockPath)
        if (existing === null) continue
        const lockHost = existing.payload?.hostname
        const sameHost = lockHost === undefined || lockHost === LOCAL_HOSTNAME
        const alive = existing.payload === null || !sameHost || isProcessAlive(existing.payload.pid)
        if (alive) {
          throw new BoardStorageError(
            'board_locked',
            'lock',
            'Board is currently locked by another active writable process.',
          )
        }
        const recheck = readExistingLock(lockPath)
        if (recheck !== null && recheck.raw === existing.raw) {
          try {
            unlinkSync(lockPath)
          } catch (unlinkError) {
            if ((unlinkError as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw new BoardStorageError(
                'board_locked',
                'lock',
                'Failed to clear stale board writer lock.',
              )
            }
          }
        }
      }
    }

    throw new BoardStorageError(
      'board_locked',
      'lock',
      'Board is currently locked by another active writable instance.',
    )
  }

  assertHeld(): void {
    if (this.released) {
      throw new BoardStorageError(
        'board_locked',
        'lock',
        'Board writer lease has already been released.',
      )
    }
    const existing = readExistingLock(this.lockPath)
    if (existing?.payload?.ownerId !== this.ownerId) {
      throw new BoardStorageError('board_locked', 'lock', 'Board writer lease ownership was lost.')
    }
  }

  release(): void {
    if (this.released) return
    this.released = true
    if (ACTIVE_WRITABLE_OWNERS.get(this.canonicalDir) === this) {
      ACTIVE_WRITABLE_OWNERS.delete(this.canonicalDir)
    }
    if (!existsSync(this.lockPath)) return
    try {
      const existing = readExistingLock(this.lockPath)
      if (existing?.payload?.ownerId === this.ownerId) {
        unlinkSync(this.lockPath)
      }
    } catch {
      return
    }
  }
}

export function isDirWritableLocked(dir: string): boolean {
  return ACTIVE_WRITABLE_OWNERS.has(canonicalizePath(dir))
}

export interface SeqFloorState {
  readonly floor: number
  readonly skipped: readonly number[]
  readonly committed: number
}

export function readSeqFloorState(dir: string): SeqFloorState {
  const floorPath = join(dir, 'seq-floor.json')
  if (!existsSync(floorPath)) return { floor: 0, skipped: [], committed: 0 }
  let raw: string
  try {
    raw = readFileSync(floorPath, 'utf8')
  } catch {
    throw new BoardStorageError('unreadable_file', 'seq_floor', 'Cannot read sequence floor file.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new BoardStorageError('corrupt_json', 'seq_floor', 'Sequence floor file is corrupt JSON.')
  }
  const failSchema: (msg: string) => never = (msg) => {
    throw new BoardStorageError('invalid_schema', 'seq_floor', msg)
  }
  const isNonNegInt = (v: unknown): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  const isPosIntArray = (v: unknown): v is number[] =>
    Array.isArray(v) && v.every((entry): entry is number => isNonNegInt(entry) && entry > 0)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    failSchema('Sequence floor file has invalid shape.')
  }
  const obj = parsed as Record<string, unknown>
  const floor = obj['floor']
  if (!isNonNegInt(floor)) failSchema('Sequence floor value must be a non-negative integer.')
  const rawCommitted = obj['committed']
  if (rawCommitted !== undefined && !isNonNegInt(rawCommitted)) {
    failSchema('Sequence floor committed value must be a non-negative integer.')
  }
  const rawSkipped = obj['skipped']
  if (rawSkipped !== undefined && !isPosIntArray(rawSkipped)) {
    failSchema('Sequence floor skipped list must contain positive integers.')
  }
  return { floor, skipped: rawSkipped ?? [], committed: rawCommitted ?? 0 }
}

export function readSeqFloor(dir: string): number {
  return readSeqFloorState(dir).floor
}

export function writeSeqFloorState(
  dir: string,
  floor: number,
  skipped: readonly number[],
  committed = 0,
): void {
  const payload = {
    floor,
    ...(committed > 0 ? { committed } : {}),
    ...(skipped.length > 0 ? { skipped: [...new Set(skipped)].sort((a, b) => a - b) } : {}),
  }
  writeJsonAtomic(join(dir, 'seq-floor.json'), payload)
}

export function writeSeqFloor(dir: string, floor: number): void {
  writeSeqFloorState(dir, floor, [])
}
