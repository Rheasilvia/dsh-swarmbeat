import { Service, type Context } from '@deepseek-ai/cordis'
import { lookupOptionalService } from '@host/compat'
import { errorMessage, isSqliteBusyError } from '@host/platform'
import {
  DEFAULT_BOARD_FORMAT_VERSIONS,
  detectBoardFormat,
  inspectInterruptedBoardMigration,
  type BoardFormatConverter,
  type BoardFormatDetectionResult,
  type BoardFormatPolicy,
  type BoardFormatReader,
} from './board/format.ts'
import type { BoardWriterLease } from './board/lock.ts'
import { DEFAULT_BOARD_FORMAT_READERS } from './board/metadata.ts'
import {
  migrateBoardUnderLease,
  type BoardMigrationFaultHooks,
  type BoardMigrationOutcome,
} from './board/migrate.ts'
import {
  inspectPersistedSwarmMemberBySession,
  inspectPersistedSwarmStatus,
  type PersistedSwarmMemberLookup,
  type PersistedSwarmStatusReport,
} from './board/reader.ts'
import { isSqliteStorageError } from './core/diagnostics.ts'
import { EXECUTOR_SQLITE_SCHEMA } from './sqlite/executor.ts'
import { TURN_INDEX_SQLITE_SCHEMA } from './sqlite/turns.ts'
import { resolveHostIo, type HostIo, type SqliteEnsureOptions } from './sqlite/io.ts'
import type {
  SqliteComponentSchema,
  SqliteEnsureMode,
  SqliteEnsureResult,
  SqliteInspectResult,
  SqliteMigrationFaultHooks,
} from './sqlite/migrate.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agySwarmMigration?: StorageMigrationService
  }
}

export type SqliteComponentHealthState =
  | 'unavailable_capability'
  | 'absent'
  | 'ready'
  | 'needs_migration'
  | 'busy'
  | 'unsupported_version'
  | 'damaged'

export interface SqliteComponentHealth {
  readonly component: string
  readonly state: SqliteComponentHealthState
  readonly version?: number
  readonly reason?: string
}

export interface SharedStorageCheckReport {
  readonly state: 'unavailable_capability' | 'absent' | 'ready' | 'migrated' | 'degraded'
  readonly components: Readonly<Record<string, SqliteComponentHealth>>
}

export interface StorageMigration {
  registerBoardFormatReader(reader: BoardFormatReader): void
  registerBoardFormatConverter(converter: BoardFormatConverter): void
  setBoardCompatibleVersions(versions: readonly number[]): void
  getBoardFormatPolicy(): BoardFormatPolicy
  detectBoardFormat(dir: string): BoardFormatDetectionResult
  inspectBoardStatus(dir: string): PersistedSwarmStatusReport
  inspectBoardMemberBySession(dir: string, sessionId: string): PersistedSwarmMemberLookup | null
  canAutoRecoverInterruptedBoard(dir: string): boolean
  prepareWritableBoard(options: {
    readonly dir: string
    readonly swarmId: string
    readonly lease: BoardWriterLease
    readonly faultHooks?: BoardMigrationFaultHooks
  }): BoardMigrationOutcome
  onBoardInvalidated(listener: (dir: string) => void): () => void
  notifyBoardInvalidated(dir: string): void
  registerSqliteComponent(schema: SqliteComponentSchema): void
  getSqliteComponentSchema(component: string): SqliteComponentSchema
  getSqliteComponentStatus(component: string): SqliteComponentHealth
  inspectSqliteComponentSync(component: string): SqliteInspectResult
  ensureSqliteComponent(
    component: string,
    mode: SqliteEnsureMode,
    options?: SqliteEnsureOptions,
  ): Promise<SqliteEnsureResult>
  checkSharedStorage(options?: {
    readonly faultHooks?: SqliteMigrationFaultHooks
  }): Promise<SharedStorageCheckReport>
  dispose(): void
}

function warnMigration(ctx: Context, message: string): void {
  if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
  else process.stderr.write(`${message}\n`)
}

export function createStorageMigration(ctx: Context, io: HostIo): StorageMigration {
  const boardReaders = new Map<number, BoardFormatReader>(
    DEFAULT_BOARD_FORMAT_READERS.map((reader) => [reader.version, reader]),
  )
  const boardConverters: BoardFormatConverter[] = []
  let compatibleVersions = new Set<number>(DEFAULT_BOARD_FORMAT_VERSIONS)
  const sqliteComponents = new Map<string, SqliteComponentSchema>([
    [EXECUTOR_SQLITE_SCHEMA.component, EXECUTOR_SQLITE_SCHEMA],
    [TURN_INDEX_SQLITE_SCHEMA.component, TURN_INDEX_SQLITE_SCHEMA],
  ])
  const invalidationListeners = new Set<(dir: string) => void>()
  let disposed = false

  const getBoardFormatPolicy = (): BoardFormatPolicy => ({
    readableVersions: new Set<number>(boardReaders.keys()),
    compatibleVersions: new Set<number>(compatibleVersions),
    readers: new Map<number, BoardFormatReader>(boardReaders),
    converters: [...boardConverters],
  })

  const notifyBoardInvalidated = (dir: string): void => {
    for (const listener of [...invalidationListeners]) {
      try {
        listener(dir)
      } catch {
        continue
      }
    }
  }

  const getSqliteComponentSchema = (component: string): SqliteComponentSchema => {
    const schema = sqliteComponents.get(component)
    if (schema === undefined) {
      throw new Error(`Unregistered SQLite component: ${component}`)
    }
    return schema
  }

  const classifySqliteError = (component: string, error: unknown): SqliteComponentHealth => {
    if (isSqliteBusyError(error)) {
      return {
        component,
        state: 'busy',
        reason: errorMessage(error),
      }
    }
    if (isSqliteStorageError(error) && error.diagnostic.code === 'unsupported_schema_version') {
      return {
        component,
        state: 'unsupported_version',
        ...(error.diagnostic.version !== undefined ? { version: error.diagnostic.version } : {}),
        reason: error.message,
      }
    }
    return {
      component,
      state: 'damaged',
      reason: errorMessage(error),
    }
  }

  const getSqliteComponentStatus = (component: string): SqliteComponentHealth => {
    if (!io.hasProfile()) {
      return { component, state: 'unavailable_capability' }
    }
    try {
      if (!io.hasSqliteFile()) {
        return { component, state: 'absent' }
      }
      const schema = getSqliteComponentSchema(component)
      const result = io.inspectSqliteComponentSync(schema)
      if (result.status === 'uninitialized') {
        return { component, state: 'absent' }
      }
      if (result.status === 'needs_migration') {
        return { component, state: 'needs_migration', version: result.version }
      }
      return { component, state: 'ready', version: result.version }
    } catch (error) {
      return classifySqliteError(component, error)
    }
  }

  const checkSharedStorage = async (
    options: { readonly faultHooks?: SqliteMigrationFaultHooks } = {},
  ): Promise<SharedStorageCheckReport> => {
    const components: Record<string, SqliteComponentHealth> = {}
    if (!io.hasProfile()) {
      for (const name of sqliteComponents.keys()) {
        components[name] = { component: name, state: 'unavailable_capability' }
      }
      return { state: 'unavailable_capability', components }
    }
    let hasFile: boolean
    try {
      hasFile = io.hasSqliteFile()
    } catch (error) {
      for (const name of sqliteComponents.keys()) {
        components[name] = classifySqliteError(name, error)
      }
      return { state: 'degraded', components }
    }
    if (!hasFile) {
      for (const name of sqliteComponents.keys()) {
        components[name] = { component: name, state: 'absent' }
      }
      return { state: 'absent', components }
    }
    let anyMigrated = false
    let anyDegraded = false
    for (const [name, schema] of sqliteComponents.entries()) {
      try {
        const res = await io.ensureSqliteComponent(schema, 'check', {
          ...(options.faultHooks !== undefined ? { faultHooks: options.faultHooks } : {}),
        })
        if (res.status === 'migrated') {
          anyMigrated = true
          components[name] = { component: name, state: 'ready', version: res.version }
        } else if (res.status === 'uninitialized') {
          components[name] = { component: name, state: 'absent' }
        } else {
          components[name] = { component: name, state: 'ready', version: res.version }
        }
      } catch (error) {
        anyDegraded = true
        const health = classifySqliteError(name, error)
        components[name] = health
        warnMigration(
          ctx,
          `SwarmBeat SQLite check failed for component "${name}": ${health.reason ?? health.state}`,
        )
      }
    }
    return {
      state: anyDegraded ? 'degraded' : anyMigrated ? 'migrated' : 'ready',
      components,
    }
  }

  const triggerLazySharedCheck = (): void => {
    if (disposed || !io.hasProfile()) return
    try {
      if (!io.hasSqliteFile()) return
    } catch (error) {
      warnMigration(ctx, `SwarmBeat shared storage check failed: ${errorMessage(error)}`)
      return
    }
    void checkSharedStorage().catch((error: unknown) => {
      warnMigration(ctx, `SwarmBeat shared storage check failed: ${errorMessage(error)}`)
    })
  }

  triggerLazySharedCheck()
  const profileWatch = !io.hasProfile()
    ? ctx.inject(['profileContext'], () => {
        triggerLazySharedCheck()
      })
    : null

  return {
    registerBoardFormatReader: (reader) => {
      boardReaders.set(reader.version, reader)
    },
    registerBoardFormatConverter: (converter) => {
      boardConverters.push(converter)
    },
    setBoardCompatibleVersions: (versions) => {
      compatibleVersions = new Set<number>(versions)
    },
    getBoardFormatPolicy,
    detectBoardFormat: (dir) => detectBoardFormat(dir, getBoardFormatPolicy()),
    inspectBoardStatus: (dir) => inspectPersistedSwarmStatus(dir, getBoardFormatPolicy()),
    inspectBoardMemberBySession: (dir, sessionId) =>
      inspectPersistedSwarmMemberBySession(dir, sessionId, getBoardFormatPolicy()),
    canAutoRecoverInterruptedBoard: (dir) => {
      const inspected = inspectInterruptedBoardMigration(dir)
      return inspected.present && inspected.journal !== null && !inspected.journal.sourceFinished
    },
    prepareWritableBoard: (options) =>
      migrateBoardUnderLease({
        dir: options.dir,
        swarmId: options.swarmId,
        lease: options.lease,
        policy: getBoardFormatPolicy(),
        onInvalidated: notifyBoardInvalidated,
        ...(options.faultHooks !== undefined ? { faultHooks: options.faultHooks } : {}),
      }),
    onBoardInvalidated: (listener) => {
      invalidationListeners.add(listener)
      return () => {
        invalidationListeners.delete(listener)
      }
    },
    notifyBoardInvalidated,
    registerSqliteComponent: (schema) => {
      sqliteComponents.set(schema.component, schema)
    },
    getSqliteComponentSchema,
    getSqliteComponentStatus,
    inspectSqliteComponentSync: (component) =>
      io.inspectSqliteComponentSync(getSqliteComponentSchema(component)),
    ensureSqliteComponent: (component, mode, options) =>
      io.ensureSqliteComponent(getSqliteComponentSchema(component), mode, options),
    checkSharedStorage,
    dispose: () => {
      if (disposed) return
      disposed = true
      invalidationListeners.clear()
      void profileWatch?.dispose()
    },
  }
}

export class StorageMigrationService extends Service {
  readonly migration: StorageMigration
  private readonly ownedIo: HostIo | null

  constructor(ctx: Context) {
    super(ctx, 'agySwarmMigration')
    const resolved = resolveHostIo(ctx)
    this.ownedIo = resolved.owned ? resolved.io : null
    this.migration = createStorageMigration(ctx, resolved.io)
  }

  protected [Service.init](): void {
    this.ctx.effect(() => () => {
      this.migration.dispose()
      if (this.ownedIo !== null) return this.ownedIo.dispose()
    })
  }

  registerBoardFormatReader(reader: BoardFormatReader): void {
    this.migration.registerBoardFormatReader(reader)
  }
  registerBoardFormatConverter(converter: BoardFormatConverter): void {
    this.migration.registerBoardFormatConverter(converter)
  }
  setBoardCompatibleVersions(versions: readonly number[]): void {
    this.migration.setBoardCompatibleVersions(versions)
  }
  getBoardFormatPolicy(): BoardFormatPolicy {
    return this.migration.getBoardFormatPolicy()
  }
  registerSqliteComponent(schema: SqliteComponentSchema): void {
    this.migration.registerSqliteComponent(schema)
  }
  getSqliteComponentStatus(component: string): SqliteComponentHealth {
    return this.migration.getSqliteComponentStatus(component)
  }
  checkSharedStorage(options?: {
    readonly faultHooks?: SqliteMigrationFaultHooks
  }): Promise<SharedStorageCheckReport> {
    return this.migration.checkSharedStorage(options)
  }
}

export function resolveStorageMigration(
  ctx: Context,
  io: HostIo,
): { readonly migration: StorageMigration; readonly owned: boolean } {
  const existing = lookupOptionalService<StorageMigrationService>(ctx, 'agySwarmMigration')
  return existing?.migration !== undefined
    ? { migration: existing.migration, owned: false }
    : { migration: createStorageMigration(ctx, io), owned: true }
}
