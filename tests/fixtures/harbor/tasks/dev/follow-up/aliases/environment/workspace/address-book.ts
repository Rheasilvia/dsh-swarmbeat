import { splitAliases } from './aliases.ts'

export function mergeAliases(fields: readonly string[]) {
  return [...new Set(splitAliases(fields.join(',')))]
}
