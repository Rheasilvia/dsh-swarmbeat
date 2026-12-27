import { DatabaseSync } from 'node:sqlite'
import { ensureSqliteComponentOnConnection, TURN_INDEX_SQLITE_SCHEMA } from '@host/persistence'
import { isSqliteBusyError } from '@host/platform'

const dbPath = process.argv[2]!
const db = new DatabaseSync(dbPath, { timeout: 0 })
try {
  const result = await ensureSqliteComponentOnConnection({
    db,
    dbPath,
    mode: 'check',
    faultHooks: {
      onAfterStep: () => {
        if (process.argv[3] === 'crash') process.exit(73)
      },
    },
    schema: {
      ...TURN_INDEX_SQLITE_SCHEMA,
      targetVersion: 2,
      steps: [
        {
          fromVersion: 1,
          toVersion: 2,
          migrate: (connection) => connection.exec('UPDATE turn_index SET finished=1'),
        },
      ],
    },
  })
  process.stdout.write(result.status)
} catch (error) {
  if (!isSqliteBusyError(error)) throw error
  process.stdout.write('busy')
} finally {
  db.close()
}
