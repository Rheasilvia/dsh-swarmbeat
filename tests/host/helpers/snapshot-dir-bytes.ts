import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function snapshotDirBytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = join(current, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(full, rel)
      else if (entry.isFile()) out[rel] = readFileSync(full).toString('base64')
    }
  }
  if (existsSync(dir)) walk(dir, '')
  return out
}
