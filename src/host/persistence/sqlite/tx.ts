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

export async function runMigrationTx<T>(
  db: DatabaseSync,
  work: (conn: DatabaseSync) => Promise<T>,
): Promise<T> {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = await work(db)
    db.exec('COMMIT')
    return value
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}
