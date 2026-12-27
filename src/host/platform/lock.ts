import { setTimeout as delay } from 'node:timers/promises'

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError')
}

export class KeyedAsyncLock {
  readonly #tails = new Map<string, Promise<void>>()

  async withLock<T>(key: string, work: () => Promise<T> | T, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw abortError(signal)
    const prev = this.#tails.get(key)
    const { promise: current, resolve: release } = Promise.withResolvers<void>()
    const tail = prev
      ? prev.then(
          () => current,
          () => current,
        )
      : current
    this.#tails.set(key, tail)
    const done = (): void => {
      release()
      if (this.#tails.get(key) === tail) this.#tails.delete(key)
    }
    if (prev !== undefined) {
      try {
        await (signal === undefined
          ? prev
          : new Promise<void>((resolve, reject) => {
              const onAbort = () => reject(abortError(signal))
              signal.addEventListener('abort', onAbort, { once: true })
              void prev.finally(() => {
                signal.removeEventListener('abort', onAbort)
                resolve()
              })
            }))
      } catch (error) {
        void prev.finally(done)
        throw error
      }
    }
    if (signal?.aborted) {
      done()
      throw abortError(signal)
    }
    try {
      return await work()
    } finally {
      done()
    }
  }

  async drainAll(): Promise<void> {
    while (this.#tails.size > 0) await Promise.allSettled(this.#tails.values())
  }
}

export function isSqliteBusyError(error: unknown): boolean {
  const code = (error as { readonly errcode?: unknown } | null)?.errcode
  return typeof code === 'number' && ((code & 0xff) === 5 || (code & 0xff) === 6)
}

export async function retrySqliteBusy<T>(
  action: () => T | Promise<T>,
  delaysMs: readonly number[] = [4, 12, 32, 64, 0],
  signal?: AbortSignal,
): Promise<T> {
  for (const ms of delaysMs) {
    if (signal?.aborted) throw abortError(signal)
    try {
      return await action()
    } catch (error) {
      if (ms <= 0 || !isSqliteBusyError(error)) throw error
      await delay(ms, undefined, signal ? { signal } : undefined)
    }
  }
  return action()
}
