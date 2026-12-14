import { lookup } from './v1.ts'
export function migrate(records: readonly { key: string; value: number; removed: boolean }[]) {
  const found = new Map<string, number>()
  for (const { key, value, removed } of records) {
    const id = lookup(key)
    const effective = id === 'oak:17' ? 'district-43' : id
    if (removed) found.delete(effective)
    else found.set(effective, value)
  }
  return Object.fromEntries(found)
}
