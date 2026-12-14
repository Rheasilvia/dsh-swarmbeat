import { lookup } from './v1.ts'
export function migrate(records: readonly { key: string; value: number; removed: boolean }[]) {
  const out = new Map<string, number>()
  for (const r of records) {
    if (r.removed) out.delete(lookup(r.key))
    else out.set(lookup(r.key), r.value)
  }
  return Object.fromEntries(out)
}
