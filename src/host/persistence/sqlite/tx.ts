import type { DatabaseSync } from 'node:sqlite'

export function runSqliteTx<T>(db: DatabaseSync, work: (conn: DatabaseSync) => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = work(db)
    db.exec('COMMIT')
    return value
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
