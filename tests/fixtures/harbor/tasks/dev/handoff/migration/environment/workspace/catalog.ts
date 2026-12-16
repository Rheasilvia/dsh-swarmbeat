export function migrate() {
  return {}
}

export function planMigration() {
  return {
    active: {},
    tombstones: [],
    ignored: 0,
    dropped: 0,
    renames: {},
  }
}
