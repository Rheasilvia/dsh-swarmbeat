import type { DatabaseSync } from 'node:sqlite'
import { inspectSqliteComponentVersion } from './backup.ts'

export interface SqliteSchemaStep {
  readonly fromVersion: number
  readonly toVersion: number
  readonly migrate: (db: DatabaseSync) => void | Promise<void>
}

export interface SqliteMigrationFaultHooks {
  readonly onBeforeBackup?: (component: string) => void
  readonly onAfterBackup?: (component: string, backupPath: string) => void
  readonly onBeforeStep?: (component: string, fromVersion: number, toVersion: number) => void
  readonly onAfterStep?: (component: string, fromVersion: number, toVersion: number) => void
  readonly onBeforeBackupRotation?: (component: string) => void
}

export type SqliteStepRunner = (
  db: DatabaseSync,
  chain: readonly SqliteSchemaStep[],
) => Promise<void>

export async function loadSqliteStepRunner(
  component: string,
  hooks?: SqliteMigrationFaultHooks,
): Promise<SqliteStepRunner> {
  const { Umzug, MigrationError } = await import('umzug')
  return async (db, chain) => {
    const plan = chain.map((step) => ({
      name: `${component}:${String(step.fromVersion)}-${String(step.toVersion)}`,
      step,
    }))
    const runner = new Umzug<DatabaseSync>({
      context: db,
      logger: undefined,
      migrations: plan.map(({ name, step }) => ({
        name,
        up: async ({ context }) => {
          hooks?.onBeforeStep?.(component, step.fromVersion, step.toVersion)
          await step.migrate(context)
        },
      })),
      storage: {
        executed: async ({ context }) => {
          const version = inspectSqliteComponentVersion(context, component)
          if (version === null) throw new Error('Missing SQLite component version')
          return plan.filter(({ step }) => step.toVersion <= version).map(({ name }) => name)
        },
        logMigration: async ({ context, name }) => {
          const step = plan.find((entry) => entry.name === name)?.step
          if (!step) throw new Error('Unknown SQLite migration')
          const result = context
            .prepare('UPDATE swarmbeat_schema SET version=? WHERE component=? AND version=?')
            .run(step.toVersion, component, step.fromVersion)
          if (result.changes !== 1) throw new Error('Unexpected SQLite component version change')
          hooks?.onAfterStep?.(component, step.fromVersion, step.toVersion)
        },
        unlogMigration: async () => {
          throw new Error('SQLite component downgrades are unsupported')
        },
      },
    })
    try {
      await runner.up()
    } catch (error) {
      if (error instanceof MigrationError) throw error.cause
      throw error
    }
  }
}
