import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { canonicalizeExistingAncestor, KeyedAsyncLock, retrySqliteBusy } from '@host/platform'
import { SQLITE_MIGRATION_DIR } from './backup.ts'
import { runMigrationTx } from './tx.ts'

export class SqliteWriteCoordinator {
  static readonly #writers = new KeyedAsyncLock()
  readonly #pending = new Set<Promise<unknown>>()

  enqueue<T>(path: string, work: () => T | Promise<T>, signal?: AbortSignal): Promise<T> {
    const pending = SqliteWriteCoordinator.#writers.withLock(
      canonicalizeExistingAncestor(path),
      () => retrySqliteBusy(work, undefined, signal),
      signal,
    )
    this.#pending.add(pending)
    return pending.finally(() => this.#pending.delete(pending))
  }

  async drain(): Promise<void> {
    await Promise.allSettled(this.#pending)
  }

  static async withMigrationLock<T>(
    path: string,
    work: (connection: DatabaseSync) => Promise<T>,
  ): Promise<T> {
    const dir = join(dirname(path), SQLITE_MIGRATION_DIR)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const lock = new DatabaseSync(join(dir, 'writer.lock'), { timeout: 0 })
    try {
      return await runMigrationTx(lock, async () => {
        const connection = new DatabaseSync(path, { timeout: 0 })
        try {
          connection.exec('PRAGMA synchronous=FULL')
          return await work(connection)
        } finally {
          connection.close()
        }
      })
    } finally {
      lock.close()
    }
  }
}
