import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

export function readJson<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch (error) {
    void error
    return fallback
  }
}

export function appendJsonLine(filePath: string, value: unknown): void {
  ensureDir(dirname(filePath))
  appendFileSync(filePath, `${JSON.stringify(value)}\n`, 'utf8')
}

export function readJsonLines<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return []
  const raw = readFileSync(filePath, 'utf8')
  const lines = raw.split('\n')
  const records: T[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      records.push(JSON.parse(trimmed) as T)
    } catch (error) {
      void error
      break
    }
  }
  return records
}

export interface FitMessagesResult<T> {
  readonly messages: readonly T[]
  readonly trimmed: boolean
}

function fitMessagesInOrder<T>(
  messages: readonly T[],
  maxBytes: number,
  fromNewest: boolean,
): FitMessagesResult<T> {
  if (messages.length === 0 || !Number.isFinite(maxBytes) || maxBytes <= 0) {
    return { messages, trimmed: false }
  }
  const kept: T[] = []
  let total = 2
  const count = messages.length
  for (let offset = 0; offset < count; offset += 1) {
    const index = fromNewest ? count - 1 - offset : offset
    const msg = messages[index]
    if (msg === undefined) continue
    const size = byteLength(JSON.stringify(msg)) + 1
    if (total + size > maxBytes) {
      if (kept.length === 0) {
        kept.push(msg)
      }
      return { messages: fromNewest ? kept.reverse() : kept, trimmed: true }
    }
    kept.push(msg)
    total += size
  }
  return { messages: fromNewest ? kept.reverse() : kept, trimmed: false }
}

export function fitMessages<T>(messages: readonly T[], maxBytes: number): FitMessagesResult<T> {
  return fitMessagesInOrder(messages, maxBytes, false)
}

export function fitMessagesNewest<T>(
  messages: readonly T[],
  maxBytes: number,
): FitMessagesResult<T> {
  return fitMessagesInOrder(messages, maxBytes, true)
}

const ACTIVE_MOUNT_KEYS = new Map<string, object>()

export function isBoardKeyMounted(mountKey: string): boolean {
  return ACTIVE_MOUNT_KEYS.has(mountKey)
}

export function registerMountedBoard(mountKey: string, board: object): void {
  ACTIVE_MOUNT_KEYS.set(mountKey, board)
}

export function releaseMountedBoard(mountKey: string, board: object): void {
  if (ACTIVE_MOUNT_KEYS.get(mountKey) === board) {
    ACTIVE_MOUNT_KEYS.delete(mountKey)
  }
}
