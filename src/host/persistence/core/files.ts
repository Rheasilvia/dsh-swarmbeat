import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  statSync,
  readFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { errorMessage, writeJsonAtomic } from '@host/platform'
import { BoardStorageError, type BoardDiagnosticFileCategory } from './diagnostics.ts'

export function isMigrationId(value: string): boolean {
  return /^\d+-[0-9a-f]{8}$/u.test(value)
}

export function isMigrationBackup(pointer: {
  readonly migrationId: string
  readonly backupPath: string
}): boolean {
  return (
    isMigrationId(pointer.migrationId) && pointer.backupPath === `backups/${pointer.migrationId}`
  )
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true })
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
  } catch {
    return fallback
  }
}

export type StrictJsonReadResult<T> =
  { readonly found: false } | { readonly found: true; readonly value: T }

export function readJsonStrict<T>(
  filePath: string,
  category: BoardDiagnosticFileCategory,
  validate: (raw: unknown) => T | null,
): StrictJsonReadResult<T> {
  if (!existsSync(filePath)) return { found: false }
  let rawText: string
  try {
    rawText = readFileSync(filePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { found: false }
    throw new BoardStorageError('unreadable_file', category)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new BoardStorageError('corrupt_json', category)
  }
  const validated = validate(parsed)
  if (validated === null) {
    throw new BoardStorageError('invalid_schema', category)
  }
  return { found: true, value: validated }
}

export function fileEndsWithNewline(filePath: string): boolean {
  if (!existsSync(filePath)) return true
  const size = statSync(filePath).size
  if (size === 0) return true
  const fd = openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(1)
    readSync(fd, buf, 0, 1, size - 1)
    return buf[0] === 0x0a
  } finally {
    closeSync(fd)
  }
}

export function appendJsonLine(filePath: string, value: unknown): void {
  ensureDir(dirname(filePath))
  const prefix = fileEndsWithNewline(filePath) ? '' : '\n'
  appendFileSync(filePath, `${prefix}${JSON.stringify(value)}\n`, 'utf8')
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

export function copyDefined<T extends object, K extends keyof T>(
  src: T,
  keys: readonly K[],
): { [P in K]?: Exclude<T[P], undefined> } {
  const out: { [P in K]?: Exclude<T[P], undefined> } = {}
  for (const key of keys) {
    const val = src[key]
    if (val !== undefined) out[key] = val as Exclude<T[typeof key], undefined>
  }
  return out
}

export function readJsonLines(filePath: string): readonly string[] {
  if (!existsSync(filePath)) return []
  return readFileSync(filePath, 'utf8').split(/\r?\n/u)
}

export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function recordFailedMigrationRun(
  runDir: string,
  migrationId: string,
  error: unknown,
  mode?: number,
): void {
  try {
    mkdirSync(runDir, mode !== undefined ? { recursive: true, mode } : { recursive: true })
    writeJsonAtomic(join(runDir, 'error.json'), {
      migrationId,
      failedAt: nowIso(),
      error: errorMessage(error),
    })
  } catch {
    return
  }
}

export function resolveVersionStepChain<
  T extends { readonly fromVersion: number; readonly toVersion: number },
>(
  fromVersion: number,
  isTarget: (version: number) => boolean,
  steps: readonly T[],
  isValidStep: (step: T) => boolean = () => true,
): readonly T[] | null {
  if (isTarget(fromVersion)) return []
  const byFrom = new Map<number, T[]>()
  for (const step of steps) {
    if (
      !Number.isSafeInteger(step.fromVersion) ||
      !Number.isSafeInteger(step.toVersion) ||
      step.fromVersion === step.toVersion ||
      !isValidStep(step)
    ) {
      continue
    }
    const list = byFrom.get(step.fromVersion) ?? []
    list.push(step)
    byFrom.set(step.fromVersion, list)
  }
  const queue: Array<{ readonly version: number; readonly chain: readonly T[] }> = [
    { version: fromVersion, chain: [] },
  ]
  const visited = new Set<number>([fromVersion])
  while (queue.length > 0) {
    const current = queue.shift()!
    for (const step of byFrom.get(current.version) ?? []) {
      if (visited.has(step.toVersion)) continue
      const next = [...current.chain, step]
      if (isTarget(step.toVersion)) return next
      visited.add(step.toVersion)
      queue.push({ version: step.toVersion, chain: next })
    }
  }
  return null
}
