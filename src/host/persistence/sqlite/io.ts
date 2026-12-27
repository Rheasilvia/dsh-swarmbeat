import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { KeyedAsyncLock, retrySqliteBusy, writeJsonAtomic } from '@host/platform'
import { lookupOptionalService } from '@host/compat'
import {
  ensureSqliteComponentOnConnection,
  inspectSqliteComponentOnConnection,
  type SqliteComponentSchema,
  type SqliteEnsureMode,
  type SqliteEnsureResult,
  type SqliteInspectResult,
  type SqliteMigrationFaultHooks,
} from './migrate.ts'
import { runSqliteTx } from './tx.ts'

export { runSqliteTx }

declare module '@deepseek-ai/cordis' {
  interface Context {
    agySwarmIo?: HostIoService
  }
}

export interface SqliteWriteOptions {
  readonly initSchema?: (db: DatabaseSync) => void
  readonly signal?: AbortSignal
}

export interface SqliteEnsureOptions {
  readonly signal?: AbortSignal
  readonly faultHooks?: SqliteMigrationFaultHooks
}

export interface HostIo {
  hasProfile(): boolean
  hasSqliteFile(): boolean
  sqliteFilePath(): string | null
  withLock<T>(key: string, work: () => Promise<T> | T, signal?: AbortSignal): Promise<T>
  readSqliteSync<T>(work: (db: DatabaseSync) => T, initSchema?: (db: DatabaseSync) => void): T
  readSqlite<T>(work: (db: DatabaseSync) => T, options?: SqliteWriteOptions): Promise<T>
  runSqliteWrite<T>(work: (db: DatabaseSync) => T, options?: SqliteWriteOptions): Promise<T>
  inspectSqliteComponentSync(schema: SqliteComponentSchema): SqliteInspectResult
  ensureSqliteComponent(
    schema: SqliteComponentSchema,
    mode: SqliteEnsureMode,
    options?: SqliteEnsureOptions,
  ): Promise<SqliteEnsureResult>
  confirmSessionDurable(agent: Agent, signal?: AbortSignal): Promise<void>
  writeJsonFile(filePath: string, value: unknown, signal?: AbortSignal): Promise<void>
  mutateConfig<T>(target: string, work: () => Promise<T> | T, signal?: AbortSignal): Promise<T>
  dispose(): Promise<void>
}

export function createHostIo(ctx: Context): HostIo {
  const locks = new KeyedAsyncLock()
  const initialized = new WeakSet<(db: DatabaseSync) => void>()
  let db: DatabaseSync | null = null
  let dbPath: string | null = null
  let disposed = false

  const profile = () => {
    const p = lookupOptionalService(ctx, 'profileContext')
    return p?.home ? p : undefined
  }
  const requireProfile = () => {
    const p = profile()
    if (!p) throw new Error('profileContext unavailable')
    return p
  }
  const assertOpen = () => {
    if (disposed) throw new Error('HostIoService disposed')
  }
  const resolveSqlitePathWithoutCreate = (): string | null => {
    const p = profile()
    if (!p) return null
    if (dbPath !== null) return dbPath
    return join(realpathSync(p.home), 'swarmbeat', 'swarmbeat.sqlite')
  }
  const hasSqliteFile = (): boolean => {
    const candidate = resolveSqlitePathWithoutCreate()
    return candidate !== null && existsSync(candidate)
  }
  const sqlitePath = (): string => {
    if (dbPath !== null) return dbPath
    const dir = join(realpathSync(requireProfile().home), 'swarmbeat')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return (dbPath = join(dir, 'swarmbeat.sqlite'))
  }
  const openSqlite = (initSchema?: (conn: DatabaseSync) => void): DatabaseSync => {
    assertOpen()
    if (db?.isOpen) {
      if (initSchema && !initialized.has(initSchema)) {
        initSchema(db)
        initialized.add(initSchema)
      }
      return db
    }
    const conn = new DatabaseSync(sqlitePath(), { timeout: 0 })
    const journalMode = (sql: string) =>
      (conn.prepare(sql).get() as { readonly journal_mode?: unknown } | undefined)?.journal_mode
    try {
      if (
        journalMode('PRAGMA journal_mode') !== 'wal' &&
        !conn.prepare("SELECT name FROM sqlite_schema WHERE type='table' LIMIT 1").get() &&
        journalMode('PRAGMA journal_mode=WAL') !== 'wal'
      ) {
        throw Object.assign(new Error('WAL unavailable'), { errcode: 5 })
      }
      conn.exec('PRAGMA synchronous=FULL')
      if (initSchema) {
        initSchema(conn)
        initialized.add(initSchema)
      }
      return (db = conn)
    } catch (error) {
      if (conn.isOpen) conn.close()
      throw error
    }
  }
  const withLock: HostIo['withLock'] = (key, work, signal) => {
    assertOpen()
    return locks.withLock(
      key,
      () => {
        assertOpen()
        return work()
      },
      signal,
    )
  }

  const runInspectComponentSync = (schema: SqliteComponentSchema): SqliteInspectResult => {
    assertOpen()
    const targetPath = resolveSqlitePathWithoutCreate()
    if (targetPath === null || !existsSync(targetPath)) {
      return { status: 'uninitialized', version: null }
    }
    if (db?.isOpen) {
      return inspectSqliteComponentOnConnection(db, schema)
    }
    const roConn = new DatabaseSync(targetPath, { readOnly: true, timeout: 0 })
    try {
      return inspectSqliteComponentOnConnection(roConn, schema)
    } finally {
      if (roConn.isOpen) roConn.close()
    }
  }

  const runEnsureComponent = (
    schema: SqliteComponentSchema,
    mode: SqliteEnsureMode,
    faultHooks?: SqliteMigrationFaultHooks,
  ): SqliteEnsureResult => {
    assertOpen()
    if (mode !== 'write' && !hasSqliteFile()) {
      return { status: 'uninitialized', version: null }
    }
    const targetPath = sqlitePath()
    const conn = openSqlite()
    return ensureSqliteComponentOnConnection({
      db: conn,
      dbPath: targetPath,
      schema,
      mode,
      ...(faultHooks !== undefined ? { faultHooks } : {}),
    })
  }

  return {
    hasProfile: () => profile() !== undefined,
    hasSqliteFile,
    sqliteFilePath: resolveSqlitePathWithoutCreate,
    withLock,
    readSqliteSync: (work, initSchema) => work(openSqlite(initSchema)),
    readSqlite: (work, options) =>
      retrySqliteBusy(() => work(openSqlite(options?.initSchema)), undefined, options?.signal),
    runSqliteWrite: (work, options) =>
      withLock(
        `sqlite:${sqlitePath()}`,
        () =>
          retrySqliteBusy(
            () => runSqliteTx(openSqlite(options?.initSchema), work),
            undefined,
            options?.signal,
          ),
        options?.signal,
      ),
    inspectSqliteComponentSync: (schema) => runInspectComponentSync(schema),
    ensureSqliteComponent: (schema, mode, options) => {
      assertOpen()
      if (mode !== 'write' && !hasSqliteFile()) {
        return Promise.resolve({ status: 'uninitialized', version: null })
      }
      const targetPath = mode === 'write' ? sqlitePath() : resolveSqlitePathWithoutCreate()!
      return withLock(
        `sqlite:${targetPath}`,
        () =>
          retrySqliteBusy(
            () => runEnsureComponent(schema, mode, options?.faultHooks),
            undefined,
            options?.signal,
          ),
        options?.signal,
      )
    },
    confirmSessionDurable: (agent, signal) =>
      withLock(
        `session:${agent.id}`,
        async () => {
          const sessions = lookupOptionalService(ctx, 'sessions')
          const persistence = lookupOptionalService(ctx, 'sessionPersistence')
          if (!sessions?.flush || !persistence?.open || !(await sessions.flush(agent.session))) {
            throw new Error()
          }
          const handle = await persistence.open(agent.id, 'read')
          try {
            if (
              handle.header?.id !== agent.id ||
              handle.header?.createdAt !== agent.session.header.createdAt
            ) {
              throw new Error()
            }
          } finally {
            await handle.close()
          }
        },
        signal,
      ),
    writeJsonFile: (filePath, value, signal) => {
      const target = resolve(filePath)
      return withLock(`file:${target}`, () => writeJsonAtomic(target, value), signal)
    },
    mutateConfig: (target, work, signal) => withLock(`config:${target}`, work, signal),
    dispose: async () => {
      if (disposed) return
      disposed = true
      await locks.drainAll()
      if (db?.isOpen) db.close()
      db = null
    },
  }
}

export class HostIoService extends Service {
  readonly io: HostIo

  constructor(ctx: Context) {
    super(ctx, 'agySwarmIo')
    this.io = createHostIo(ctx)
  }

  protected [Service.init](): void {
    this.ctx.effect(() => () => this.io.dispose())
  }
}

export function resolveHostIo(ctx: Context): { readonly io: HostIo; readonly owned: boolean } {
  const existing = lookupOptionalService<HostIoService>(ctx, 'agySwarmIo')
  return existing?.io !== undefined
    ? { io: existing.io, owned: false }
    : { io: createHostIo(ctx), owned: true }
}
