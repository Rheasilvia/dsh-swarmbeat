import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'

const WIN32_RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80] as const
const WIN32_TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const DEFAULT_REMOVE_MAX_RETRIES = 4
const DEFAULT_REMOVE_RETRY_DELAY_MS = 25

export interface WriteJsonAtomicDeps {
  readonly platform?: NodeJS.Platform
  readonly pid?: number
  readonly randomUUID?: () => string
  readonly mkdirSync?: (dirPath: string, options: { readonly recursive: true }) => void
  readonly writeFileSync?: (filePath: string, content: string, encoding: 'utf8') => void
  readonly renameSync?: (oldPath: string, newPath: string) => void
  readonly unlinkSync?: (filePath: string) => void
  readonly sleep?: (ms: number) => void
}

function defaultSleepSync(ms: number): void {
  const signal = new Int32Array(new SharedArrayBuffer(4))
  Atomics.wait(signal, 0, 0, ms)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function readErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const record = error as { readonly code?: unknown }
  return typeof record.code === 'string' ? record.code : undefined
}

function isWin32TransientLockError(error: unknown): boolean {
  const code = readErrorCode(error)
  return code !== undefined && WIN32_TRANSIENT_LOCK_CODES.has(code)
}

function renameWithWin32Retry(
  tempPath: string,
  filePath: string,
  platform: NodeJS.Platform,
  rename: (oldPath: string, newPath: string) => void,
  sleep: (ms: number) => void,
): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      rename(tempPath, filePath)
      return
    } catch (error) {
      const delayMs = WIN32_RENAME_RETRY_DELAYS_MS[attempt]
      if (platform !== 'win32' || delayMs === undefined || !isWin32TransientLockError(error)) {
        throw error
      }
      sleep(delayMs)
    }
  }
}

export function writeBytesAtomic(filePath: string, data: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${String(process.pid)}.${randomUUID()}.tmp`
  try {
    writeFileSync(tempPath, data)
    renameWithWin32Retry(tempPath, filePath, process.platform, renameSync, defaultSleepSync)
  } catch (error) {
    try {
      unlinkSync(tempPath)
    } catch (cleanupError) {
      void cleanupError
    }
    throw error
  }
}

export function writeJsonAtomic(
  filePath: string,
  value: unknown,
  deps?: WriteJsonAtomicDeps,
): void {
  const platform = deps?.platform ?? process.platform
  const pid = deps?.pid ?? process.pid
  const nextUuid = deps?.randomUUID ?? randomUUID
  const ensureDir = deps?.mkdirSync ?? ((dirPath, options) => mkdirSync(dirPath, options))
  const write = deps?.writeFileSync ?? writeFileSync
  const rename = deps?.renameSync ?? renameSync
  const unlink = deps?.unlinkSync ?? unlinkSync
  const sleep = deps?.sleep ?? defaultSleepSync

  ensureDir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${String(pid)}.${nextUuid()}.tmp`
  try {
    write(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    renameWithWin32Retry(tempPath, filePath, platform, rename, sleep)
  } catch (error) {
    try {
      unlink(tempPath)
    } catch (cleanupError) {
      void cleanupError
    }
    throw error
  }
}

export interface RemoveTreeOptions {
  readonly recursive: true
  readonly force: true
  readonly maxRetries: number
  readonly retryDelay: number
}

export interface RemoveTreeDeps {
  readonly rmSync?: (targetPath: string, options: RemoveTreeOptions) => void
  readonly maxRetries?: number
  readonly retryDelay?: number
}

export interface RemoveTreeAsyncDeps {
  readonly rm?: (targetPath: string, options: RemoveTreeOptions) => Promise<void>
  readonly maxRetries?: number
  readonly retryDelay?: number
}

export function removeTree(targetPath: string, deps?: RemoveTreeDeps): void {
  const remove = deps?.rmSync ?? rmSync
  const maxRetries = deps?.maxRetries ?? DEFAULT_REMOVE_MAX_RETRIES
  const retryDelay = deps?.retryDelay ?? DEFAULT_REMOVE_RETRY_DELAY_MS
  remove(targetPath, {
    recursive: true,
    force: true,
    maxRetries,
    retryDelay,
  })
}

export async function removeTreeAsync(
  targetPath: string,
  deps?: RemoveTreeAsyncDeps,
): Promise<void> {
  const remove = deps?.rm ?? rm
  const maxRetries = deps?.maxRetries ?? DEFAULT_REMOVE_MAX_RETRIES
  const retryDelay = deps?.retryDelay ?? DEFAULT_REMOVE_RETRY_DELAY_MS
  await remove(targetPath, {
    recursive: true,
    force: true,
    maxRetries,
    retryDelay,
  })
}
